using System.Buffers.Binary;
using System.Net;
using System.Text;
using System.Text.Json;
using WingAudioEngineerBridge.Analysis;
using WingAudioEngineerBridge.Audio;
using WingAudioEngineerBridge.Console;
using WingAudioEngineerBridge.Services;

var checks = new (string Name, Action Run)[]
{
    ("read-only query encoding", ReadOnlyQueryEncoding),
    ("OSC response parsing", OscResponseParsing),
    ("malformed OSC rejection", MalformedOscRejection),
    ("firmware compatibility", FirmwareCompatibility),
    ("peak RMS and clipping analysis", PeakRmsAndClipping),
    ("interleaved per-channel analysis", InterleavedChannelMeasurements),
    ("rolling spectrum and stereo", RollingSpectrumAndStereo),
    ("simultaneous all-input advice", SimultaneousAdvice),
    ("all-input spectral advice", AllInputSpectralAdvice),
    ("simultaneous synthetic demo advice", SyntheticDemoAdvice),
    ("console change attribution", ConsoleChanges),
    ("paced synthetic console cycle", SyntheticConsoleCycle),
    ("console disconnect and retry", ConsoleDisconnectRetry),
    ("console field freshness", ConsoleFieldFreshness),
    ("console history persistence", ConsoleHistoryPersistence),
    ("explicit mapping validation", MappingValidation),
    ("silence detection", SilenceDetection),
    ("FFT frequency-bin accuracy", FftFrequencyBinAccuracy),
    ("Copilot context contains only verified query state", CopilotContextBoundary),
    ("Copilot audio context freshness and privacy", CopilotAudioContext)
};

foreach (var check in checks)
{
    check.Run();
    Console.WriteLine($"PASS {check.Name}");
}

static void ReadOnlyQueryEncoding()
{
    var packet = OscMessageCodec.CreateReadQuery("/ch/14/$name");
    Assert(packet.Length % 4 == 0, "OSC query must be padded to a multiple of four.");
    Assert(Encoding.ASCII.GetString(packet).TrimEnd('\0') == "/ch/14/$name", "Query address changed.");
    AssertThrows<ArgumentException>(() => OscMessageCodec.CreateReadQuery("/ch/14/fdr, f -2"));
    AssertThrows<ArgumentException>(() => OscMessageCodec.CreateReadQuery("/ch/41/$name"));
}

static void OscResponseParsing()
{
    var response = BuildMessage("/ch/14/$fdr", ",sff", writer =>
    {
        WriteOscString(writer, "-3.0");
        WriteFloat(writer, 0.675f);
        WriteFloat(writer, -3f);
    });

    var parsed = OscMessageCodec.Parse(response);
    Assert(parsed.Address == "/ch/14/$fdr", "Address did not round-trip.");
    Assert(parsed.Arguments.Count == 3, "Unexpected argument count.");
    Assert(parsed.Arguments[0] is string, "String argument was not decoded.");
    Assert(parsed.Arguments[1] is float first && Math.Abs(first - 0.675f) < 0.0001f, "First float is wrong.");
    Assert(parsed.Arguments[2] is float last && Math.Abs(last + 3f) < 0.0001f, "Last float is wrong.");
}

static void MalformedOscRejection()
{
    AssertThrows<InvalidDataException>(() => OscMessageCodec.Parse(new byte[] { 0x2f, 0x61 }));
    var legacyMessage = OscMessageCodec.Parse(new byte[] { 0x2f, 0x61, 0x00, 0x00 });
    Assert(legacyMessage.Arguments.Count == 0, "Legacy OSC messages without type tags should be supported.");
    var badTags = BuildMessage("/ch/1/$mute", ",z", _ => { });
    AssertThrows<InvalidDataException>(() => OscMessageCodec.Parse(badTags));
}

static void FirmwareCompatibility()
{
    Assert(WingOscClient.IsFirmwareDocumented("3.0.6-27"), "Firmware floor should be accepted.");
    Assert(WingOscClient.IsFirmwareDocumented("3.1.3-b"), "Newer documented firmware should be accepted.");
    Assert(!WingOscClient.IsFirmwareDocumented("3.0.6-26"), "Firmware below the documented floor must be rejected.");
    Assert(!WingOscClient.IsFirmwareDocumented("unknown"), "Unknown firmware must be rejected.");
    Assert(WingOscClient.IsPrivateIPv4(IPAddress.Parse("192.168.1.62")), "Private LAN addresses should be accepted.");
    Assert(!WingOscClient.IsPrivateIPv4(IPAddress.Parse("203.0.113.10")), "Public addresses must be rejected.");
}

static void PeakRmsAndClipping()
{
    var measurement = DSPAnalysisEngine.Analyze(new float[] { 1, -1, 0, 0 });
    Assert(Math.Abs(measurement.PeakDbfs) < 0.0001, "Full-scale peak must be 0 dBFS.");
    Assert(Math.Abs(measurement.RmsDbfs + 3.0103) < 0.001, "RMS level is incorrect.");
    Assert(Math.Abs(measurement.CrestFactorDb - 3.0103) < 0.001, "Crest factor is incorrect.");
    Assert(measurement.NearFullScaleSamples == 2, "Near-full-scale sample count is incorrect.");
}

static void SilenceDetection()
{
    var measurement = DSPAnalysisEngine.Analyze(new float[1024]);
    Assert(measurement.IsSilent, "Zero input should be silent.");
    Assert(double.IsNegativeInfinity(measurement.PeakDbfs), "Zero peak should be negative infinity dBFS.");
}

static void InterleavedChannelMeasurements()
{
    var measurements = DSPAnalysisEngine.AnalyzeInterleaved(
        new float[] { 1, 0, -1, 0, 0.5f, 0 },
        channelCount: 2);

    Assert(measurements.Count == 2, "One result should be returned per input channel.");
    Assert(Math.Abs(measurements[0].PeakDbfs) < 0.0001, "Channel 1 peak should be 0 dBFS.");
    Assert(measurements[0].NearFullScaleSamples == 2, "Channel 1 clipping count is incorrect.");
    Assert(measurements[1].IsSilent, "Silent channel should remain independently silent.");
    Assert(double.IsNegativeInfinity(measurements[1].RmsDbfs), "Silent channel RMS should be negative infinity.");
    AssertThrows<ArgumentException>(() =>
        DSPAnalysisEngine.AnalyzeInterleaved(new float[] { 0, 1, 0 }, channelCount: 2));
    AssertThrows<ArgumentOutOfRangeException>(() =>
        DSPAnalysisEngine.AnalyzeInterleaved(new float[] { 0 }, channelCount: 49));
}

static void RollingSpectrumAndStereo()
{
    const int size = AudioWindow.WindowSize;
    var window = new AudioWindow(2, 48000);
    AssertThrows<InvalidOperationException>(() => window.Spectrum(1));
    var input = new float[size * 2];
    for (var i = 0; i < size; i++)
    {
        input[2 * i] = (float)Math.Sin(2 * Math.PI * 85 * i / size);
        input[2 * i + 1] = -input[2 * i];
    }
    var now = DateTimeOffset.UtcNow;
    window.Append(input.AsSpan(0, 1000), now);
    window.Append(input.AsSpan(1000), now);
    var peak = window.Spectrum(1).Bins.Skip(1).MaxBy(bin => bin.LevelDbfs)!;
    Assert(Math.Abs(peak.FrequencyHz - 48000d * 85 / size) < 0.01, "Rolling spectrum has the wrong peak.");
    Assert(Math.Abs(window.Stereo(1, 2).Measurement.Correlation!.Value + 1) < 0.0001,
        "Inverted stereo signals must have correlation -1.");
    AssertThrows<ArgumentException>(() => window.Stereo(1, 1));
    window.Append(new float[size * 2], DateTimeOffset.UtcNow);
    Assert(window.Stereo(1, 2).Measurement.Correlation is null, "Silence has undefined correlation.");
    window.Append(input, DateTimeOffset.UtcNow - TimeSpan.FromSeconds(3));
    AssertThrows<InvalidOperationException>(() => window.Spectrum(1));
}

static void SimultaneousAdvice()
{
    var accumulator = new AudioAdviceAccumulator(3);
    var time = DateTimeOffset.UtcNow;
    var first = DSPAnalysisEngine.AnalyzeInterleaved(new float[] { 1, 0.1f, 0.8f }, 3);
    Assert(accumulator.Add(first, time) is null, "Advice should wait for a complete interval.");
    var later = DSPAnalysisEngine.AnalyzeInterleaved(new float[] { 0, 0, 0 }, 3);
    var advice = accumulator.Add(later, time.AddSeconds(1))!;
    Assert(advice.Count == 2 && advice[0].Input == 1 && advice[0].Severity == "HIGH" &&
        advice[1].Input == 3 && advice[1].Severity == "WARNING",
        "Transient issues on separate unselected channels must both be retained and prioritized.");
    Assert(accumulator.Add(later, time.AddSeconds(2))!.Count == 0, "Previous interval advice must clear.");
}

static void ConsoleChanges()
{
    var store = new ConsoleStateStore();
    var baseline = new ReadOnlyChannelSnapshot(1, "A", -3, false, DateTimeOffset.UtcNow, "WING", "VERIFIED");
    store.Save("192.168.1.1", baseline);
    store.Save("192.168.1.2", baseline with { Name = "Other" });
    store.Save("192.168.1.1", baseline with { Name = "B", Muted = true });
    var changes = store.Changes();
    Assert(changes.Count == 2 && changes.All(change => change.IpAddress == "192.168.1.1"),
        "Changes must compare only observations for the same console and channel.");
}

static void SyntheticConsoleCycle()
{
    var client = new SyntheticWingClient();
    var snapshots = new List<ReadOnlyChannelSnapshot>();
    var timer = System.Diagnostics.Stopwatch.StartNew();
    client.ReadCycleAsync(IPAddress.Parse("192.168.1.62"), Enumerable.Range(1, 40).ToArray(),
        snapshots.Add, CancellationToken.None).GetAwaiter().GetResult();
    timer.Stop();
    Assert(client.Discoveries == 1 && client.Queries == 120 && snapshots.Count == 40,
        "A cycle must discover once and query all three documented fields per channel.");
    Assert(timer.Elapsed >= TimeSpan.FromSeconds(5.95) && timer.Elapsed < TimeSpan.FromSeconds(30),
        "Synthetic cycle should respect pacing and finish within the freshness target.");
    Assert(snapshots.All(snapshot => snapshot.NameRetrievedAt <= snapshot.FaderRetrievedAt &&
        snapshot.FaderRetrievedAt <= snapshot.MuteRetrievedAt), "Each field must retain its own retrieval time.");
    Console.WriteLine($"Synthetic 40-channel cycle: {timer.Elapsed.TotalSeconds:F2}s (not hardware performance)");
}

static void ConsoleFieldFreshness()
{
    var store = new ConsoleStateStore();
    var now = DateTimeOffset.UtcNow;
    store.Save("192.168.1.1", new ReadOnlyChannelSnapshot(1, "A", -3, false, now, "WING", "UNVERIFIED",
        now, now - TimeSpan.FromMinutes(1), null));
    using var context = JsonDocument.Parse(store.CreatePromptContext());
    var channel = context.RootElement.GetProperty("channels")[0];
    Assert(channel.GetProperty("nameFreshness").GetString() == "CURRENT" &&
        channel.GetProperty("faderFreshness").GetString() == "STALE" &&
        channel.GetProperty("muteFreshness").GetString() == "STALE" &&
        channel.GetProperty("freshness").GetString() == "STALE",
        "Each field, including legacy values without timestamps, needs independent freshness.");
}

static void ConsoleDisconnectRetry()
{
    var client = new SyntheticWingClient { FailOnce = true };
    var store = new ConsoleStateStore();
    var monitor = new ConsoleMonitor(store, () => client);
    try
    {
        monitor.StartAsync(IPAddress.Parse("192.168.1.62"), new[] { 1 }, CancellationToken.None).GetAwaiter().GetResult();
        var deadline = DateTime.UtcNow.AddSeconds(6);
        while (store.Observations().Count == 0 && DateTime.UtcNow < deadline) Thread.Sleep(50);
        Assert(client.Discoveries >= 2 && store.Observations().Count == 1,
            "A failed query must abort and retry a new discovery cycle.");
        Assert(client.RetryDelay >= TimeSpan.FromSeconds(1.9),
            "A disconnected console must not be retried immediately.");
    }
    finally { monitor.DisposeAsync().AsTask().GetAwaiter().GetResult(); }
}

static void AllInputSpectralAdvice()
{
    const int size = AudioWindow.WindowSize;
    const int rate = 48000;
    var low = Enumerable.Range(0, size).Select(i => 0.5f * (float)Math.Sin(2 * Math.PI * 58.59375 * i / rate)).ToArray();
    var high = Enumerable.Range(0, size).Select(i => 0.5f * (float)Math.Sin(2 * Math.PI * 996.09375 * i / rate)).ToArray();
    var summaries = new[]
    {
        DSPAnalysisEngine.AnalyzeSpectralBalance(low, rate),
        DSPAnalysisEngine.AnalyzeSpectralBalance(high, rate),
        DSPAnalysisEngine.AnalyzeSpectralBalance(new float[size], rate)
    };
    Assert(summaries[0].LowFrequencyFraction > 0.9, "Low-frequency energy fraction is incorrect.");
    Assert(summaries[1].LowFrequencyFraction < 0.01, "High-frequency tone must not look bass-dominated.");
    Assert(summaries[2].LowFrequencyFraction is null, "Silence must not have a spectral fraction.");
    var advice = SpectralAdvice.Evaluate(summaries, DateTimeOffset.UtcNow);
    Assert(advice.Count == 1 && advice[0].Input == 1 && advice[0].Severity == "INFO",
        "Only the bass-dominated audible input should receive cautious informational advice.");
}

static void SyntheticDemoAdvice()
{
    var first = DemoAdviceProvider.Create(DateTimeOffset.FromUnixTimeSeconds(1000));
    var second = DemoAdviceProvider.Create(DateTimeOffset.FromUnixTimeSeconds(1001));
    Assert(first.Source.Contains("SIMULATED", StringComparison.Ordinal), "Demo must be labeled simulated.");
    Assert(first.Advice.Count >= 3 && first.Advice[0].Input == 2 && first.Advice[0].Severity == "HIGH" &&
        first.Advice[1].Input == 7 && first.Advice[1].Severity == "WARNING" &&
        first.Advice.Any(item => item.Input == 11 && item.Severity == "INFO"),
        "Demo must generate prioritized advice for multiple unselected inputs.");
    Assert(first.Advice.All(item => item.Source.Contains("SIMULATED", StringComparison.Ordinal)),
        "Every demo observation must be marked simulated.");
    Assert(first.Advice[1].Message != second.Advice[1].Message, "Demo signals must update deterministically.");
}

static void MappingValidation()
{
    var mappings = new AudioMappings();
    mappings.Set(new AudioMappingConfiguration("Driver A", new[]
    {
        new AudioMapping(1, "FOH Left", null, "Unknown"),
        new AudioMapping(2, "FOH Right", 1, "Post fader")
    }));
    Assert(mappings.Get().Mappings.Count == 2, "Mappings must be stored.");
    AssertThrows<ArgumentException>(() => mappings.Set(new AudioMappingConfiguration("Driver A", new[]
    {
        new AudioMapping(1, "FOH Left", null, "Unknown"),
        new AudioMapping(2, "FOH Left", null, "Unknown")
    })));
}

static void ConsoleHistoryPersistence()
{
    var directory = Path.Combine(Path.GetTempPath(), $"wing-advisor-test-{Guid.NewGuid():N}");
    var path = Path.Combine(directory, "history.json");
    try
    {
        var store = new ConsoleStateStore(path);
        var baseline = new ReadOnlyChannelSnapshot(1, "A", -3, false, DateTimeOffset.UtcNow, "WING", "UNVERIFIED");
        store.Save("192.168.1.1", baseline);
        store.Save("192.168.1.1", baseline with { Name = "B" });
        var restored = new ConsoleStateStore(path);
        Assert(restored.Observations().Single().Snapshot.Name == "B", "Latest observation must survive restart.");
        Assert(restored.Changes().Single().Before == "A", "Change history must survive restart.");
    }
    finally
    {
        if (File.Exists(path)) File.Delete(path);
        var temporary = path + ".tmp";
        if (File.Exists(temporary)) File.Delete(temporary);
        if (Directory.Exists(directory)) Directory.Delete(directory);
    }
}

static void FftFrequencyBinAccuracy()
{
    const int size = 4096;
    const int sampleRate = 48000;
    const double toneHz = (double)sampleRate * 85 / size;
    var samples = Enumerable.Range(0, size)
        .Select(index => 0.5f * (float)Math.Sin(2 * Math.PI * toneHz * index / sampleRate))
        .ToArray();
    var bins = DSPAnalysisEngine.AnalyzeSpectrum(samples, sampleRate, size);
    var peakBin = bins.Skip(1).Take(bins.Count - 2).MaxBy(bin => bin.LevelDbfs)
        ?? throw new InvalidOperationException("FFT returned no frequency bins.");
    Assert(Math.Abs(peakBin.FrequencyHz - toneHz) < 15, "FFT peak is outside one-bin tolerance.");
    Assert(Math.Abs(peakBin.LevelDbfs + 6.0206) < 0.1, "Window-normalized tone amplitude is incorrect.");
}

static void CopilotContextBoundary()
{
    var store = new ConsoleStateStore();
    store.Save("192.168.1.62", new ReadOnlyChannelSnapshot(
        14,
        "Lead Vocal",
        -3,
        false,
        DateTimeOffset.UtcNow - TimeSpan.FromMinutes(1),
        "WING OSC read query",
        "VERIFIED"));

    using var context = JsonDocument.Parse(store.CreatePromptContext());
    var root = context.RootElement;
    var channels = root.GetProperty("channels");
    Assert(channels.GetArrayLength() == 1, "Only explicitly queried channel state should be included.");
    Assert(channels[0].GetProperty("freshness").GetString() == "STALE", "Old state must be labeled stale.");
    Assert(root.GetProperty("source").GetString()!.Contains("not audio measurement", StringComparison.Ordinal),
        "Console settings must not be presented as audio measurements.");
    Assert(!root.ToString().Contains("SIMULATED", StringComparison.Ordinal),
        "Demonstration data must not enter the Copilot context.");
    for (var channel = 1; channel <= 40; channel++)
    {
        store.Save("192.168.1.63", new ReadOnlyChannelSnapshot(
            channel, "Channel", -10, false, DateTimeOffset.UtcNow, "WING", "UNVERIFIED"));
    }
    using var bounded = JsonDocument.Parse(store.CreatePromptContext());
    Assert(bounded.RootElement.GetProperty("truncated").GetBoolean(), "A truncated context must be labeled.");
    Assert(bounded.RootElement.GetProperty("channels").GetArrayLength() == 40, "Chat context must be bounded.");
}

static void CopilotAudioContext()
{
    var now = DateTimeOffset.UtcNow;
    var measurement = DSPAnalysisEngine.Analyze(new float[] { 0.5f, -0.5f });
    var state = new AudioCaptureState(true, "Private driver name", 48000, 1, 2, 0, null,
        now, new[] { measurement }, Array.Empty<AudioAdvice>(), null, null);
    using var current = JsonDocument.Parse(AudioPromptContext.Create(state, now));
    Assert(current.RootElement.GetProperty("status").GetString() == "CURRENT" &&
        current.RootElement.GetProperty("inputs").GetArrayLength() == 1,
        "Fresh active capture must supply bounded per-input measurements.");
    var text = current.RootElement.ToString();
    Assert(!text.Contains("Private driver name", StringComparison.Ordinal) &&
        !text.Contains("\"samples\"", StringComparison.OrdinalIgnoreCase) &&
        !text.Contains("SIMULATED", StringComparison.Ordinal),
        "Audio context must not include driver names, raw samples or demo data.");
    foreach (var unavailable in new[]
    {
        state with { Active = false },
        state with { LastError = "failed" },
        state with { UpdatedAt = now - TimeSpan.FromSeconds(3) },
        state with { UpdatedAt = now + TimeSpan.FromSeconds(1) },
        state with { Measurements = Array.Empty<AudioMeasurement>() }
    })
    {
        using var result = JsonDocument.Parse(AudioPromptContext.Create(unavailable, now));
        Assert(result.RootElement.GetProperty("status").GetString() == "UNAVAILABLE OR STALE" &&
            result.RootElement.GetProperty("inputs").ValueKind == JsonValueKind.Null,
            "Stopped, failed, stale, future or incomplete capture must not provide measurements.");
    }
    Assert(!new CopilotChatRequest("question", true).IncludeAudio, "Audio context must be opt-in.");
}

static byte[] BuildMessage(string address, string tags, Action<MemoryStream> writeArguments)
{
    using var stream = new MemoryStream();
    WriteOscString(stream, address);
    WriteOscString(stream, tags);
    writeArguments(stream);
    while (stream.Length % 4 != 0)
    {
        stream.WriteByte(0);
    }

    return stream.ToArray();
}

static void WriteOscString(Stream stream, string value)
{
    var bytes = Encoding.UTF8.GetBytes(value);
    stream.Write(bytes);
    stream.WriteByte(0);
    while (stream.Position % 4 != 0)
    {
        stream.WriteByte(0);
    }
}

static void WriteFloat(Stream stream, float value)
{
    Span<byte> bytes = stackalloc byte[sizeof(float)];
    BinaryPrimitives.WriteInt32BigEndian(bytes, BitConverter.SingleToInt32Bits(value));
    stream.Write(bytes);
}

static void Assert(bool condition, string message)
{
    if (!condition)
    {
        throw new InvalidOperationException(message);
    }
}

static void AssertThrows<TException>(Action action) where TException : Exception
{
    try
    {
        action();
    }

    catch (TException)
    {
        return;
    }

    throw new InvalidOperationException($"Expected {typeof(TException).Name}.");
}

sealed class SyntheticWingClient : WingOscClient
{
    public int Discoveries { get; private set; }
    public int Queries { get; private set; }
    public bool FailOnce { get; init; }
    public TimeSpan RetryDelay { get; private set; }
    private DateTimeOffset? _failureAt;
    public SyntheticWingClient() : base(TimeSpan.FromSeconds(1)) { }
    public override Task<WingIdentity> DiscoverAsync(IPAddress address, CancellationToken cancellationToken)
    {
        Discoveries++;
        if (_failureAt.HasValue && RetryDelay == TimeSpan.Zero) RetryDelay = DateTimeOffset.UtcNow - _failureAt.Value;
        return Task.FromResult(new WingIdentity(address.ToString(), "Synthetic", "WING", "TEST", "3.1.3"));
    }
    protected override Task<OscMessage> QueryAsync(IPAddress address, string path, CancellationToken cancellationToken)
    {
        OscMessageCodec.CreateReadQuery(path);
        Queries++;
        if (FailOnce && Queries == 1)
        {
            _failureAt = DateTimeOffset.UtcNow;
            throw new System.Net.Sockets.SocketException((int)System.Net.Sockets.SocketError.TimedOut);
        }
        object value = path.EndsWith("$name", StringComparison.Ordinal) ? "Synthetic" :
            path.EndsWith("$mute", StringComparison.Ordinal) ? 0 : -3f;
        return Task.FromResult(new OscMessage(path, new[] { value }));
    }
}
