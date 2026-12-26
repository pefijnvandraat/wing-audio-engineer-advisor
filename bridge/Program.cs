using System.Net;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Text.Json.Serialization;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.Http.Features;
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
builder.WebHost.ConfigureKestrel(options => options.Limits.MaxRequestBodySize = 32768);
builder.Services.ConfigureHttpJsonOptions(options =>
    options.SerializerOptions.NumberHandling = JsonNumberHandling.AllowNamedFloatingPointLiterals);
var historyPath = Path.Combine(
    Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
    "WingAudioEngineerAdvisor", $"history-{port}.json");
builder.Services.AddSingleton(new ConsoleStateStore(historyPath));
builder.Services.AddSingleton<ConsoleMonitor>();
builder.Services.AddSingleton<SnapshotStore>();
var mappingsPath = Path.Combine(
    Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
    "WingAudioEngineerAdvisor", $"audio-mappings-{port}.json");
builder.Services.AddSingleton(new AudioMappings(mappingsPath));
var advisorSettingsPath = Path.Combine(
    Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
    "WingAudioEngineerAdvisor", $"advisor-settings-{port}.json");
builder.Services.AddSingleton(new AdvisorSettings(advisorSettingsPath));
builder.Services.AddSingleton<CopilotAdvisorService>();
builder.Services.AddSingleton<ASIOCaptureManager>();
var audioHistoryPath = Path.Combine(
    Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
    "WingAudioEngineerAdvisor", $"audio-history-{port}.json");
builder.Services.AddSingleton(new AudioHistoryStore(audioHistoryPath));
builder.Services.AddSingleton<AudioHistoryService>();
builder.Services.AddHostedService(provider => provider.GetRequiredService<AudioHistoryService>());
var adviceHistoryPath = Path.Combine(
    Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
    "WingAudioEngineerAdvisor", $"advice-history-{port}.json");
builder.Services.AddSingleton(new AdviceTracker(adviceHistoryPath));
builder.Services.AddSingleton<AdviceTrackingService>();
builder.Services.AddHostedService(provider => provider.GetRequiredService<AdviceTrackingService>());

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

    if (context.Request.Method == "POST" && context.Request.Path == "/api/snapshot")
    {
        var limit = context.Features.Get<IHttpMaxRequestBodySizeFeature>();
        if (limit is not null) limit.MaxRequestBodySize = SnapshotStore.MaximumBytes;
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

app.MapGet("/api/snapshot", (SnapshotStore snapshot, ConsoleStateStore state, ConsoleMonitor monitor) =>
    Results.Ok(new { snapshot = snapshot.Current, comparisons = snapshot.Compare(state, monitor.Status, DateTimeOffset.UtcNow),
        notice = "Imported offline snapshot, not current console state. Comparisons use only fresh readings from the active monitoring session." }));
app.MapPost("/api/snapshot", async (HttpContext context, SnapshotStore snapshot) =>
{
    if (!IsAllowedOrigin(context, port)) return Results.StatusCode(403);
    if (context.Request.ContentLength > SnapshotStore.MaximumBytes) return Results.StatusCode(413);
    try
    {
        using var buffer = new MemoryStream();
        var chunk = new byte[16384];
        int read;
        while ((read = await context.Request.Body.ReadAsync(chunk, context.RequestAborted)) > 0)
        {
            if (buffer.Length + read > SnapshotStore.MaximumBytes) return Results.StatusCode(413);
            buffer.Write(chunk, 0, read);
        }
        return Results.Ok(snapshot.Import(buffer.ToArray()));
    }
    catch (JsonException) { return Results.BadRequest(new { error = "Snapshot is not valid JSON." }); }
    catch (ArgumentException exception) { return Results.BadRequest(new { error = exception.Message }); }
});
app.MapDelete("/api/snapshot", (HttpContext context, SnapshotStore snapshot) =>
{
    if (!IsAllowedOrigin(context, port)) return Results.StatusCode(403);
    snapshot.Remove();
    return Results.Ok(new { removed = true });
});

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
app.MapGet("/api/audio/history", (AudioHistoryStore store, AudioHistoryService history, int? limit) =>
{
    if (limit is < 1 or > AudioHistoryStore.MaximumEntries)
        return Results.BadRequest(new { error = $"Limit must be between 1 and {AudioHistoryStore.MaximumEntries}." });
    return Results.Ok(new
    {
        status = history.Status,
        entries = store.Recent(limit ?? 20),
        notice = "Historical ASIO measurements from individual captured buffers, sampled every 10 seconds; not raw audio or integrated loudness."
    });
});
app.MapGet("/api/demo/advice", (ASIOCaptureManager capture, AdvisorSettings settings) =>
{
    var state = capture.State;
    if (state.Active || state.LastError is not null)
        return Results.Conflict(new { error = "Demo advice is unavailable while capture is active or has failed." });
    return Results.Ok(DemoAdviceProvider.Create(DateTimeOffset.UtcNow, settings.Get().PeakThresholds));
});
app.MapGet("/api/advisor/settings", (AdvisorSettings settings) => Results.Ok(settings.Get()));
app.MapPost("/api/advisor/settings", (HttpContext context, AdvisorSettings settings, AdvisorConfiguration configuration) =>
{
    if (!IsAllowedOrigin(context, port)) return Results.StatusCode(403);
    try { settings.Set(configuration); return Results.Ok(settings.Get()); }
    catch (ArgumentException exception) { return Results.BadRequest(new { error = exception.Message }); }
    catch (IOException exception) { return Results.Problem(title: "Could not save advisor settings", detail: exception.Message); }
    catch (UnauthorizedAccessException exception) { return Results.Problem(title: "Could not save advisor settings", detail: exception.Message); }
});
app.MapGet("/api/advice/history", (AdviceTracker tracker, AdviceTrackingService service) =>
    Results.Ok(new { status = service.Status, entries = tracker.Entries(),
        reviewVersion = 2,
        notice = "Only derived ASIO observations are tracked. Stopped, failed or stale capture does not resolve an issue." }));
app.MapPost("/api/advice/{id:guid}/status", (HttpContext context, Guid id, AdviceStatusRequest request, AdviceTracker tracker) =>
{
    if (!IsAllowedOrigin(context, port)) return Results.StatusCode(403);
    try { return Results.Ok(tracker.SetStatus(id, request.Status, DateTimeOffset.UtcNow, request.ExpectedVersion)); }
    catch (ArgumentException exception) { return Results.BadRequest(new { error = exception.Message }); }
    catch (InvalidOperationException exception) { return Results.Conflict(new { error = exception.Message }); }
    catch (KeyNotFoundException exception) { return Results.NotFound(new { error = exception.Message }); }
    catch (IOException exception) { return Results.Problem(title: "Could not save advice status", detail: exception.Message); }
    catch (UnauthorizedAccessException exception) { return Results.Problem(title: "Could not save advice status", detail: exception.Message); }
});

app.MapGet("/api/audio/mappings", (AudioMappings mappings) => Results.Ok(mappings.Get()));
app.MapPost("/api/audio/mappings", (HttpContext context, AudioMappings mappings, AudioMappingConfiguration configuration) =>
{
    if (!IsAllowedOrigin(context, port)) return Results.StatusCode(403);
    try { mappings.Set(configuration); return Results.Ok(mappings.Get()); }
    catch (ArgumentException exception) { return Results.BadRequest(new { error = exception.Message }); }
    catch (IOException exception) { return Results.Problem(title: "Could not save audio mappings", detail: exception.Message); }
    catch (UnauthorizedAccessException exception) { return Results.Problem(title: "Could not save audio mappings", detail: exception.Message); }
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

app.MapGet("/api/audio/loudness", (ASIOCaptureManager capture, int left, int right) =>
{
    try { return Results.Ok(capture.GetStereoLoudness(left, right)); }
    catch (ArgumentException exception) { return Results.BadRequest(new { error = exception.Message }); }
    catch (InvalidOperationException exception) { return Results.Conflict(new { error = exception.Message }); }
    catch (NotSupportedException exception) { return Results.Conflict(new { error = exception.Message }); }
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
app.MapGet("/api/console/channel-inspector/{channel:int}", (int channel, ConsoleStateStore store, ConsoleMonitor monitor) =>
{
    if (channel is < 1 or > 40) return Results.BadRequest(new { error = "Channel must be between 1 and 40." });
    var before = monitor.Status;
    var result = ChannelInspector.Create(store, before, channel, DateTimeOffset.UtcNow);
    var after = monitor.Status;
    if (!after.Active || after.LastError is not null || after.IpAddress != before.IpAddress ||
        after.StartedAt != before.StartedAt || !after.Channels.Contains(channel))
        return Results.Ok(ChannelInspector.Create(store, after with { Active = false }, channel, DateTimeOffset.UtcNow));
    return Results.Ok(result);
});
app.MapGet("/api/console/history", (ConsoleStateStore store) => Results.Ok(new
{
    observations = store.Observations(),
    processing = store.Processing(),
    changes = store.Changes(),
    retention = "Locally persisted, up to 1000 observations and 1000 changes per listening port."
}));
app.MapGet("/api/change-comparisons", (ConsoleStateStore store, AudioHistoryStore audioHistory) =>
    Results.Ok(AudioChangeComparisons.Create(store.Changes(), audioHistory.Recent(AudioHistoryStore.MaximumEntries))));
app.MapGet("/api/report", (HttpContext context, ConsoleStateStore store, ConsoleMonitor monitor,
    ASIOCaptureManager capture, AudioMappings mappings, AudioHistoryStore audioHistory, AudioHistoryService historyService,
    AdviceTracker adviceTracker, AdviceTrackingService adviceTrackingService, SnapshotStore snapshot) =>
{
    SnapshotOutputPair? selectedPair;
    try { selectedPair = SnapshotOutputPairs.Compare(snapshot.Current, context.Request.Query["foh"].FirstOrDefault(), context.Request.Query["stream"].FirstOrDefault()); }
    catch (ArgumentException exception) { return Results.BadRequest(new { error = exception.Message }); }
    context.Response.Headers.ContentDisposition = "attachment; filename=\"wing-advisor-report.json\"";
    var audio = capture.State;
    var (streamLoudness, streamLoudnessStatus) = ReadStreamLoudness(capture, mappings);
    return Results.Ok(new
    {
        generatedAt = DateTimeOffset.UtcNow,
        notice = "Observations only; mappings are user-declared, hardware verification is required, and no raw audio is included.",
        audio,
        audioFreshness = audio.IsFreshAt(DateTimeOffset.UtcNow) ? "CURRENT" : "UNAVAILABLE OR STALE",
        streamLoudness,
        streamLoudnessStatus,
        streamLoudnessNotice = "User-declared stereo mapping; gated integration resets on mapping changes or capture gaps, and is limited to six hours. The 4x interpolated peak may under-read. Neither measurement is compliance verified.",
        mappings = mappings.Get(),
        consoleMonitor = monitor.Status,
        observations = store.Observations(),
        processing = store.Processing(),
        changes = store.Changes(),
        audioChangeComparisons = AudioChangeComparisons.Create(store.Changes(), audioHistory.Recent(AudioHistoryStore.MaximumEntries)),
        audioHistory = audioHistory.Recent(AudioHistoryStore.MaximumEntries),
        audioHistoryStatus = historyService.Status,
        importedSnapshot = snapshot.Current,
        snapshotOutputPair = selectedPair,
        snapshotComparisons = snapshot.Compare(store, monitor.Status, DateTimeOffset.UtcNow),
        trackedAdvice = adviceTracker.Entries(),
        adviceTrackingStatus = adviceTrackingService.Status,
        audioHistoryNotice = "Historical per-buffer ASIO measurements sampled every 10 seconds; not raw audio or integrated loudness.",
        retention = "Locally persisted, up to 1000 observations and 1000 changes per listening port."
    });
});
app.MapGet("/api/report.csv", (HttpContext context, ConsoleStateStore store, ASIOCaptureManager capture,
    AudioMappings mappings, AudioHistoryStore audioHistory, AdviceTracker adviceTracker, SnapshotStore snapshot, ConsoleMonitor monitor) =>
{
    SnapshotOutputPair? selectedPair;
    try { selectedPair = SnapshotOutputPairs.Compare(snapshot.Current, context.Request.Query["foh"].FirstOrDefault(), context.Request.Query["stream"].FirstOrDefault()); }
    catch (ArgumentException exception) { return Results.BadRequest(new { error = exception.Message }); }
    var changes = store.Changes();
    var history = audioHistory.Recent(AudioHistoryStore.MaximumEntries);
    var report = CsvReport.Create(DateTimeOffset.UtcNow, capture.State, mappings.Get(), store.Observations(),
        store.Processing(), changes, history, adviceTracker.Entries(), AudioChangeComparisons.Create(changes, history),
        snapshot.Current, snapshot.Compare(store, monitor.Status, DateTimeOffset.UtcNow), selectedPair);
    var data = Encoding.UTF8.GetPreamble().Concat(Encoding.UTF8.GetBytes(report)).ToArray();
    return Results.File(data, "text/csv; charset=utf-8", "wing-advisor-report.csv");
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
    ConsoleMonitor monitor,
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
        var monitorStatus = monitor.Status;
        var includeConsole = monitorStatus.Active && monitorStatus.LastError is null;
        var response = await copilot.AskAsync(
            request.Question.Trim(),
            stateStore.CreatePromptContext(includeConsole ? monitorStatus.IpAddress : null,
                includeConsole ? monitorStatus.StartedAt : null, includeConsole ? monitorStatus.Channels : null),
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

static (LoudnessSnapshot? Snapshot, string Status) ReadStreamLoudness(ASIOCaptureManager capture, AudioMappings mappings)
{
    var mapping = mappings.Get();
    var state = capture.State;
    if (!state.IsFreshAt(DateTimeOffset.UtcNow) || mapping.DeviceName != state.DeviceName ||
        !mapping.UpdatedAt.HasValue || mapping.UpdatedAt > state.UpdatedAt)
        return (null, "Fresh capture and a matching user-declared mapping are required.");
    var left = mapping.Mappings.FirstOrDefault(entry => entry.Role == "Stream Left")?.Input;
    var right = mapping.Mappings.FirstOrDefault(entry => entry.Role == "Stream Right")?.Input;
    if (!left.HasValue || !right.HasValue || left == right || left > state.InputChannels || right > state.InputChannels)
        return (null, "Two valid, distinct user-declared livestream inputs are required.");
    try
    {
        var result = capture.GetStereoLoudness(left.Value, right.Value);
        if (!ReferenceEquals(mapping, mappings.Get()))
            return (null, "The livestream mapping changed while loudness was being read.");
        return (result, "ASIO input pair; mapping and tap points are user-declared.");
    }
    catch (InvalidOperationException exception) { return (null, exception.Message); }
    catch (NotSupportedException exception) { return (null, exception.Message); }
}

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
