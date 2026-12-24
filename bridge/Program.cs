using System.Net;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Text.Json.Serialization;
using WingAudioEngineerBridge.Audio;
using WingAudioEngineerBridge.Analysis;
using WingAudioEngineerBridge.Services;
using WingAudioEngineerBridge.Console;

Environment.SetEnvironmentVariable("COPILOT_TELEMETRY_DISABLED", "true");

var builder = WebApplication.CreateBuilder(new WebApplicationOptions
{
    Args = args,
    WebRootPath = Path.Combine(AppContext.BaseDirectory, "wwwroot")
});
var portText = Environment.GetEnvironmentVariable("WING_ADVISOR_PORT") ?? "8765";
if (!int.TryParse(portText, out var port) || port is < 1024 or > 65535)
{
    throw new InvalidOperationException("WING_ADVISOR_PORT must be a port number between 1024 and 65535.");
}
builder.WebHost.UseUrls($"http://127.0.0.1:{port}");
builder.WebHost.ConfigureKestrel(options => options.Limits.MaxRequestBodySize = 8192);
builder.Services.ConfigureHttpJsonOptions(options =>
    options.SerializerOptions.NumberHandling = JsonNumberHandling.AllowNamedFloatingPointLiterals);
var historyPath = Path.Combine(
    Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
    "WingAudioEngineerAdvisor", $"history-{port}.json");
builder.Services.AddSingleton(new ConsoleStateStore(historyPath));
builder.Services.AddSingleton<ConsoleMonitor>();
builder.Services.AddSingleton<AudioMappings>();
builder.Services.AddSingleton<CopilotAdvisorService>();
builder.Services.AddSingleton<ASIOCaptureManager>();

var app = builder.Build();
app.Use(async (context, next) =>
{
    var origin = context.Request.Headers.Origin.ToString();
    var host = context.Request.Host;
    if ((host.Host != "127.0.0.1" && !string.Equals(host.Host, "localhost", StringComparison.OrdinalIgnoreCase)) ||
        host.Port != port ||
        context.Request.Headers["Sec-Fetch-Site"] == "cross-site" ||
        (origin.Length > 0 && origin != $"http://127.0.0.1:{port}" && origin != $"http://localhost:{port}"))
    {
        context.Response.StatusCode = StatusCodes.Status403Forbidden;
        return;
    }

    await next();
});
app.UseDefaultFiles();
app.UseStaticFiles();

app.MapGet("/api/healthz", () => Results.Ok(new
{
    status = "ready",
    console = "not connected",
    audio = "not connected",
    mode = "read-only",
    copilotChat = CopilotAdvisorService.IsEnabled ? "enabled" : "disabled"
}));

app.MapGet("/api/audio/devices", () =>
{
    try
    {
        return Results.Ok(new
        {
            supported = OperatingSystem.IsWindows(),
            devices = ASIOCaptureManager.GetDeviceNames()
        });
    }
    catch (COMException exception)
    {
        return Results.Problem(
            title: "ASIO device enumeration failed",
            detail: exception.Message,
            statusCode: StatusCodes.Status503ServiceUnavailable);
    }
});

app.MapGet("/api/audio/state", (ASIOCaptureManager capture) => Results.Ok(capture.State));
app.MapGet("/api/demo/advice", (ASIOCaptureManager capture) =>
{
    var state = capture.State;
    if (state.Active || state.LastError is not null)
        return Results.Conflict(new { error = "Demo advice is unavailable while capture is active or has failed." });
    return Results.Ok(DemoAdviceProvider.Create(DateTimeOffset.UtcNow));
});

app.MapGet("/api/audio/mappings", (AudioMappings mappings) => Results.Ok(mappings.Get()));
app.MapPost("/api/audio/mappings", (HttpContext context, AudioMappings mappings, AudioMappingConfiguration configuration) =>
{
    if (!IsAllowedOrigin(context, port)) return Results.StatusCode(403);
    try { mappings.Set(configuration); return Results.Ok(mappings.Get()); }
    catch (ArgumentException exception) { return Results.BadRequest(new { error = exception.Message }); }
});

app.MapGet("/api/audio/spectrum/{input:int}", (ASIOCaptureManager capture, int input) =>
{
    try { return Results.Ok(capture.GetSpectrum(input)); }
    catch (ArgumentException exception) { return Results.BadRequest(new { error = exception.Message }); }
    catch (InvalidOperationException exception) { return Results.Conflict(new { error = exception.Message }); }
});

app.MapGet("/api/audio/stereo", (ASIOCaptureManager capture, int left, int right) =>
{
    try { return Results.Ok(capture.GetStereo(left, right)); }
    catch (ArgumentException exception) { return Results.BadRequest(new { error = exception.Message }); }
    catch (InvalidOperationException exception) { return Results.Conflict(new { error = exception.Message }); }
});

app.MapPost("/api/audio/start", async (
    HttpContext context,
    ASIOCaptureManager capture,
    AudioCaptureStartRequest request) =>
{
    if (!IsAllowedOrigin(context, port))
    {
        return Results.StatusCode(StatusCodes.Status403Forbidden);
    }

    try
    {
        var state = await capture.StartAsync(
            request.DeviceName,
            request.ChannelCount,
            request.SampleRate,
            context.RequestAborted);
        return Results.Ok(state);
    }
    catch (PlatformNotSupportedException exception)
    {
        return Results.Problem(title: "ASIO is unavailable", detail: exception.Message, statusCode: 501);
    }
    catch (ArgumentException exception)
    {
        return Results.BadRequest(new { error = exception.Message });
    }
    catch (NotSupportedException exception)
    {
        return Results.Conflict(new { error = exception.Message });
    }
    catch (InvalidOperationException exception)
    {
        return Results.Conflict(new { error = exception.Message });
    }
    catch (COMException exception)
    {
        return Results.Problem(
            title: "ASIO capture could not start",
            detail: exception.Message,
            statusCode: StatusCodes.Status503ServiceUnavailable);
    }
});

app.MapPost("/api/audio/stop", async (HttpContext context, ASIOCaptureManager capture) =>
{
    if (!IsAllowedOrigin(context, port))
    {
        return Results.StatusCode(StatusCodes.Status403Forbidden);
    }

    try
    {
        return Results.Ok(await capture.StopAsync(context.RequestAborted));
    }
    catch (COMException exception)
    {
        return Results.Problem(
            title: "ASIO capture could not stop cleanly",
            detail: exception.Message,
            statusCode: StatusCodes.Status503ServiceUnavailable);
    }
});

app.MapGet("/api/console/discover", async (HttpContext context, string? ip) =>
{
    if (!TryParseConsoleIp(ip, out var address))
    {
        return Results.BadRequest(new { error = "Provide a valid IPv4 address for the WING console." });
    }

    try
    {
        var client = new WingOscClient(TimeSpan.FromMilliseconds(1500));
        var identity = await client.DiscoverAsync(address, context.RequestAborted);
        return Results.Ok(new
        {
            identity.Name,
            identity.Model,
            identity.Firmware,
            protocol = "OSC / UDP",
            firmwareCompatibility = WingOscClient.IsFirmwareDocumented(identity.Firmware)
                ? "documented"
                : "unverified"
        });
    }
    catch (SocketException exception)
    {
        return Results.Problem(
            title: "Console discovery failed",
            detail: exception.Message,
            statusCode: StatusCodes.Status504GatewayTimeout);
    }
    catch (InvalidDataException exception)
    {
        return Results.Problem(
            title: "Console returned an unexpected discovery response",
            detail: exception.Message,
            statusCode: StatusCodes.Status502BadGateway);
    }
});

app.MapGet("/api/console/channels/{channel:int}", async (
    HttpContext context,
    ConsoleStateStore stateStore,
    string? ip,
    int channel) =>
{
    if (!TryParseConsoleIp(ip, out var address))
    {
        return Results.BadRequest(new { error = "Provide a valid IPv4 address for the WING console." });
    }

    if (channel is < 1 or > 40)
    {
        return Results.BadRequest(new { error = "Channel must be between 1 and 40." });
    }

    try
    {
        var client = new WingOscClient(TimeSpan.FromMilliseconds(1500));
        var identity = await client.DiscoverAsync(address, context.RequestAborted);
        if (!WingOscClient.IsFirmwareDocumented(identity.Firmware))
        {
            return Results.Conflict(new
            {
                error = "Firmware is outside the documented compatibility range; channel queries were not sent.",
                firmware = identity.Firmware,
                status = "unverified"
            });
        }

        var state = await client.ReadChannelAsync(address, identity, channel, context.RequestAborted);
        stateStore.Save(address.ToString(), state);
        return Results.Ok(state);
    }
    catch (SocketException exception)
    {
        return Results.Problem(
            title: "Console query failed",
            detail: exception.Message,
            statusCode: StatusCodes.Status504GatewayTimeout);
    }
    catch (InvalidDataException exception)
    {
        return Results.Problem(
            title: "Console returned an unexpected OSC response",
            detail: exception.Message,
            statusCode: StatusCodes.Status502BadGateway);
    }
    catch (NotSupportedException exception)
    {
        return Results.Conflict(new { error = exception.Message, status = "unverified" });
    }
});

app.MapGet("/api/console/monitor", (ConsoleMonitor monitor) => Results.Ok(monitor.Status));
app.MapGet("/api/console/history", (ConsoleStateStore store) => Results.Ok(new
{
    observations = store.Observations(),
    changes = store.Changes(),
    retention = "Locally persisted, up to 1000 observations and 1000 changes per listening port."
}));
app.MapGet("/api/report", (HttpContext context, ConsoleStateStore store, ConsoleMonitor monitor,
    ASIOCaptureManager capture, AudioMappings mappings) =>
{
    context.Response.Headers.ContentDisposition = "attachment; filename=\"wing-advisor-report.json\"";
    return Results.Ok(new
    {
        generatedAt = DateTimeOffset.UtcNow,
        notice = "Observations only; mappings are user-declared, hardware verification is required, and no raw audio is included.",
        audio = capture.State,
        audioFreshness = capture.State.Active && capture.State.LastError is null &&
            DateTimeOffset.UtcNow - capture.State.UpdatedAt <= TimeSpan.FromSeconds(2) &&
            capture.State.Measurements.Count > 0 ? "CURRENT" : "UNAVAILABLE OR STALE",
        mappings = mappings.Get(),
        consoleMonitor = monitor.Status,
        observations = store.Observations(),
        changes = store.Changes(),
        retention = "Locally persisted, up to 1000 observations and 1000 changes per listening port."
    });
});
app.MapPost("/api/console/monitor/start", async (HttpContext context, ConsoleMonitor monitor, ConsoleMonitorRequest request) =>
{
    if (!IsAllowedOrigin(context, port)) return Results.StatusCode(403);
    if (!TryParseConsoleIp(request.IpAddress, out var ip) || request.Channels is null)
        return Results.BadRequest(new { error = "Provide a private console IP and selected channels." });
    try { await monitor.StartAsync(ip, request.Channels, context.RequestAborted); return Results.Ok(monitor.Status); }
    catch (ArgumentException exception) { return Results.BadRequest(new { error = exception.Message }); }
    catch (InvalidOperationException exception) { return Results.Conflict(new { error = exception.Message }); }
});
app.MapPost("/api/console/monitor/stop", async (HttpContext context, ConsoleMonitor monitor) =>
{
    if (!IsAllowedOrigin(context, port)) return Results.StatusCode(403);
    await monitor.StopAsync(context.RequestAborted);
    return Results.Ok(monitor.Status);
});

app.MapPost("/api/chat", async (
    HttpContext context,
    CopilotAdvisorService copilot,
    ConsoleStateStore stateStore,
    ASIOCaptureManager capture,
    CopilotChatRequest request) =>
{
    if (!IsAllowedOrigin(context, port))
    {
        return Results.StatusCode(StatusCodes.Status403Forbidden);
    }

    if (!CopilotAdvisorService.IsEnabled)
    {
        return Results.NotFound(new { error = "Copilot Chat is disabled in the bridge configuration." });
    }

    if (!request.Consent)
    {
        return Results.BadRequest(new { error = "Explicit consent is required before sending a prompt to Copilot." });
    }

    if (string.IsNullOrWhiteSpace(request.Question) || request.Question.Length > 4000)
    {
        return Results.BadRequest(new { error = "Question must contain 1 to 4000 characters." });
    }

    try
    {
        var response = await copilot.AskAsync(
            request.Question.Trim(),
            stateStore.CreatePromptContext(),
            request.IncludeAudio ? AudioPromptContext.Create(capture.State, DateTimeOffset.UtcNow) : null,
            context.RequestAborted);
        return Results.Ok(new { response });
    }
    catch (OperationCanceledException) when (context.RequestAborted.IsCancellationRequested)
    {
        return Results.StatusCode(StatusCodes.Status499ClientClosedRequest);
    }
    catch (IOException exception)
    {
        return Results.Problem(
            title: "Copilot Chat could not reach its runtime or model service",
            detail: exception.Message,
            statusCode: StatusCodes.Status503ServiceUnavailable);
    }
    catch (HttpRequestException exception)
    {
        return Results.Problem(
            title: "Copilot Chat could not reach its model service",
            detail: exception.Message,
            statusCode: StatusCodes.Status503ServiceUnavailable);
    }
    catch (InvalidOperationException exception)
    {
        return Results.Problem(
            title: "Copilot Chat is not available",
            detail: exception.Message,
            statusCode: StatusCodes.Status503ServiceUnavailable);
    }
});

app.Run();

static bool IsAllowedOrigin(HttpContext context, int port) =>
    context.Request.Headers.Origin.ToString() is var origin &&
    (origin == $"http://127.0.0.1:{port}" || origin == $"http://localhost:{port}");

static bool TryParseConsoleIp(string? value, out IPAddress address)
{
    address = IPAddress.None;
    if (!IPAddress.TryParse(value, out var parsed) || !WingOscClient.IsPrivateIPv4(parsed))
    {
        return false;
    }

    address = parsed;
    return true;
}

public sealed record AudioCaptureStartRequest(string DeviceName, int ChannelCount, int SampleRate);
