using System.Buffers.Binary;
using System.Net;
using System.Text;
using System.Text.Json;
using WingAudioEngineerBridge.Analysis;
using WingAudioEngineerBridge.Audio;
using WingAudioEngineerBridge.Console;
using WingAudioEngineerBridge.Services;

if (args.Contains("--print-demo-json", StringComparer.Ordinal))
{
    Console.WriteLine(JsonSerializer.Serialize(DemoAdviceProvider.Create(DateTimeOffset.UtcNow),
        new JsonSerializerOptions(JsonSerializerDefaults.Web)));
    return;
}

var checks = new (string Name, Action Run)[]
{
    ("read-only query encoding", ReadOnlyQueryEncoding),
    ("read-only channel node dump", ReadOnlyNodeDump),
    ("filtered channel inspector", FilteredChannelInspector),
    ("OSC response parsing", OscResponseParsing),
    ("malformed OSC rejection", MalformedOscRejection),
    ("firmware compatibility", FirmwareCompatibility),
    ("peak RMS and clipping analysis", PeakRmsAndClipping),
    ("interleaved per-channel analysis", InterleavedChannelMeasurements),
    ("ASIO driver STA lifecycle", AsioDriverThreadAffinity),
    ("capture continuity gaps", CaptureGaps),
    ("rolling spectrum and stereo", RollingSpectrumAndStereo),
    ("K-weighted stereo loudness", StereoLoudness),
    ("synthetic loudness range", SyntheticLoudnessRange),
    ("inter-sample peak estimation", InterSamplePeaks),
    ("synthetic 48-input loudness timing", LoudnessTiming),
    ("synthetic 48-input queue stability", SyntheticQueueStability),
    ("simultaneous all-input advice", SimultaneousAdvice),
    ("weighted dynamics observation", DynamicsAdvice),
    ("all-input spectral advice", AllInputSpectralAdvice),
    ("sustained narrow-band observation", SustainedToneAdvice),
    ("cross-input spectral overlap", SpectralOverlap),
    ("synthetic 48-input spectral timing", SpectralTiming),
    ("simultaneous synthetic demo advice", SyntheticDemoAdvice),
    ("console change attribution", ConsoleChanges),
    ("paced synthetic console cycle", SyntheticConsoleCycle),
    ("console processing validation", ConsoleProcessingValidation),
    ("console disconnect and retry", ConsoleDisconnectRetry),
    ("console field freshness", ConsoleFieldFreshness),
    ("console history persistence", ConsoleHistoryPersistence),
    ("audio measurement history", AudioHistoryPersistence),
    ("explicit mapping validation", MappingValidation),
    ("audio mapping persistence", MappingPersistence),
    ("CSV report safety and freshness", CsvReportSafety),
    ("advice lifecycle and gaps", AdviceLifecycle),
    ("feedback growth advice tracking", FeedbackGrowthTracking),
    ("configurable peak thresholds", ConfigurablePeakThresholds),
    ("time-aligned change comparisons", TimeAlignedComparisons),
    ("offline snapshot import and comparison", SnapshotImport),
    ("silence detection", SilenceDetection),
    ("FFT frequency-bin accuracy", FftFrequencyBinAccuracy),
    ("Copilot context contains only verified query state", CopilotContextBoundary),
    ("Copilot audio context freshness and privacy", CopilotAudioContext),
    ("Copilot availability defaults and opt-out", CopilotAvailability),
    ("Copilot offline client configuration", CopilotOfflineConfiguration)
};

static void FilteredChannelInspector()
{
    var now = DateTimeOffset.UtcNow;
    var store = new ConsoleStateStore();
    var fields = new Dictionary<string, WingNodeValue>
    {
        ["main.1.on"] = new("1", "1", false),
        ["main.1.lvl"] = new("-5.0", "-5.0", false),
        ["main.1.pre"] = new("0", "0", false),
        ["send.2.on"] = new("1", "1", false),
        ["send.2.lvl"] = new("-oo", "-oo", false),
        ["send.2.mode"] = new("PRE", "PRE", false),
        ["preins.on"] = new("1", "1", false),
        ["preins.ins"] = new("FX3", "FX3", false),
        ["send.3.lvl"] = new("999", "999", false),
        ["name"] = new("\"private\"", "private", true),
        ["postins.$stat"] = new("OK", "OK", false)
    };
    store.SaveDump("192.0.2.1", new ReadOnlyChannelDump(1, fields, now, "synthetic", "synthetic"));
    var monitor = new ConsoleMonitorStatus(true, "192.0.2.1", new[] { 1 }, now, null, now.AddSeconds(-1));
    var result = ChannelInspector.Create(store, monitor, 1, now);
    Assert(result.Available && result.Sends.Count == 2 && result.Inserts.Count == 1, "Only valid allowlisted fields should be projected.");
    Assert(result.Sends[0] is { Destination: "Main 1", LevelDb: -5, Enabled: true, Mode: "POST" }, "Main send projection is wrong.");
    Assert(result.Sends[1] is { Destination: "Bus 2", Silence: true, Mode: "PRE" }, "Bus send projection is wrong.");
    Assert(result.Inserts[0] is { Slot: "FX3", Enabled: true }, "Insert projection is wrong.");
    Assert(!JsonSerializer.Serialize(result).Contains("private") && !JsonSerializer.Serialize(result).Contains("$stat"),
        "Unrelated and reflected raw node data must not be exposed.");
    Assert(!ChannelInspector.Create(store, monitor, 1, now.AddSeconds(31)).Available, "Stale nodes must not be exposed.");
    Assert(!ChannelInspector.Create(store, monitor with { StartedAt = now.AddSeconds(1) }, 1, now).Available, "Previous sessions must not be exposed.");
    Assert(!ChannelInspector.Create(store, monitor with { IpAddress = "192.0.2.2" }, 1, now).Available, "Other consoles must not be exposed.");
    Assert(!ChannelInspector.Create(store, monitor with { LastError = "synthetic" }, 1, now).Available, "Failed monitoring must not be exposed.");
}

foreach (var check in checks)
{
    if (args.Length > 0 && !args.Contains(check.Name, StringComparer.OrdinalIgnoreCase)) continue;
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
    foreach (var address in new[] { "/ch/1/in/conn/grp", "/ch/40/in/conn/in", "/ch/2/eq/on",
        "/ch/2/eq/mdl", "/ch/2/dyn/on", "/ch/2/dyn/mdl", "/ch/2/flt/lc", "/ch/2/flt/lcf" })
        Assert(OscMessageCodec.Parse(OscMessageCodec.CreateReadQuery(address)).Arguments.Count == 0,
            "Processing requests must have no arguments.");
    AssertThrows<ArgumentException>(() => OscMessageCodec.CreateReadQuery("/ch/1/eq/1g"));
    AssertThrows<ArgumentException>(() => OscMessageCodec.CreateReadQuery("/ch/1/dyn/mdl/value"));
    AssertThrows<ArgumentException>(() => OscMessageCodec.CreateReadQuery("/ch/+1/eq/on"));
}

static void ReadOnlyNodeDump()
{
    var packet = OscMessageCodec.CreateChannelDumpQuery(1);
    var decoded = OscMessageCodec.Parse(packet);
    Assert(decoded.Address == "/ch/1" && decoded.Arguments.Count == 1 &&
        decoded.Arguments[0] is string value && value == "*", "Only the fixed documented node read may be sent.");
    AssertThrows<ArgumentOutOfRangeException>(() => OscMessageCodec.CreateChannelDumpQuery(41));
    var parsed = WingNodeDump.Parse("in.set.srcauto=0,altsrc=1,.conn.grp=LCL,in=1,..name=\"A,B\",mute=0,fdr=-oo,flt.lcf=10k02,.eq.mdl=STD,ratio='1:3',");
    Assert(parsed["in.set.altsrc"].Text == "1" && parsed["in.conn.grp"].Text == "LCL" &&
        parsed["name"].Text == "A,B" && parsed["name"].Quoted && parsed["fdr"].Text == "-oo" &&
        parsed["flt.lcf"].Text == "10k02" && parsed["eq.mdl"].Text == "STD" &&
        parsed["eq.ratio"].Text == "1:3", "Node hierarchy and raw special values must be preserved.");
    Assert(WingNodeDump.TryNumber(parsed["flt.lcf"], out var khz) && Math.Abs(khz - 10020) < 0.001 &&
        WingNodeDump.TryNumber(parsed["fdr"], out var infinite) && double.IsNegativeInfinity(infinite) &&
        !WingNodeDump.TryNumber(parsed["eq.ratio"], out _), "Special numeric formats must remain unambiguous.");
    AssertThrows<InvalidDataException>(() => WingNodeDump.Parse("a=1,a=2,"));
    AssertThrows<InvalidDataException>(() => WingNodeDump.Parse("..name=A,"));
    AssertThrows<InvalidDataException>(() => WingNodeDump.Parse("name=\"unterminated,"));
    AssertThrows<InvalidDataException>(() => WingNodeDump.Parse("name=\"escaped\\\"quote\","));
    AssertThrows<InvalidDataException>(() => WingNodeDump.Parse("name=\"first\"junk\"last\","));
    AssertThrows<InvalidDataException>(() => WingNodeDump.Parse("name=first\"junk\"last,"));
    var ip = IPAddress.Parse("192.168.1.62");
    var identity = new WingIdentity(ip.ToString(), "Synthetic", "WING", "TEST", "3.1.3");
    var client = new SyntheticWingClient();
    var dump = client.ReadChannelDumpAsync(ip, identity, 1, CancellationToken.None).GetAwaiter().GetResult();
    Assert(client.DumpQueries == 1 && dump.Fields["name"].Text == "Synthetic" &&
        dump.Fields["eq.on"].Text == "1", "Validated node reads must preserve returned controls.");
    AssertThrows<InvalidDataException>(() => new SyntheticWingClient { InvalidDump = true }
        .ReadChannelDumpAsync(ip, identity, 1, CancellationToken.None).GetAwaiter().GetResult());
    AssertThrows<NotSupportedException>(() => client.ReadChannelDumpAsync(ip, identity with { Firmware = "2.1" },
        1, CancellationToken.None).GetAwaiter().GetResult());
    var fast = new SyntheticWingClient { CompleteDump = true };
    var processing = new List<ReadOnlyChannelProcessing>();
    var dumps = new List<ReadOnlyChannelDump>();
    string? warning = null;
    fast.ReadPrioritizedMonitoringPassAsync(ip, new[] { 1, 2 }, new[] { 1, 2 }, _ => { },
        processing.Add, CancellationToken.None, dumps.Add, (_, message) => warning = message).GetAwaiter().GetResult();
    Assert(fast.Queries == 6 && fast.DumpQueries == 2 && processing.Count == 2 && dumps.Count == 2 &&
        warning is null && processing[0].LowCutFrequencyHz?.Value == 80,
        "A complete node read should provide processing fields without individual queries.");
    var fallback = new SyntheticWingClient { InvalidDump = true };
    processing.Clear(); dumps.Clear(); var invalidated = new List<int>();
    fallback.ReadPrioritizedMonitoringPassAsync(ip, new[] { 1, 2 }, new[] { 1, 2 }, _ => { },
        processing.Add, CancellationToken.None, dumps.Add, (channel, message) =>
        { invalidated.Add(channel); warning = message; }).GetAwaiter().GetResult();
    Assert(fallback.Queries == 22 && fallback.DumpQueries == 1 && processing.Count == 2 &&
        dumps.Count == 0 && warning is not null && invalidated.SequenceEqual(new[] { 1, 2 }),
        "A failed node group must visibly fall back to individual documented reads.");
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
    Assert(WingOscClient.IsFirmwareDocumented("3.1-0-gabcdef12:release"), "Two-part release firmware above the floor should be accepted.");
    Assert(!WingOscClient.IsFirmwareDocumented("3.0.6-26"), "Firmware below the documented floor must be rejected.");
    Assert(!WingOscClient.IsFirmwareDocumented("unknown"), "Unknown firmware must be rejected.");
    foreach (var invalid in new[] { "3.0-0-gabcdef12:release", "2.9-0-gabcdef12:release",
        "4.0-0-gabcdef12:release", "3.1-0-gabcdef12:beta", "3.1-0-gabcdef12:release-extra",
        "3.1-0-gxyz:release", "prefix3.1.3", "3.1.3-rc1", "4.0.0", "3.0.6",
        "3.1.3-999999999999999999999" })
        Assert(!WingOscClient.IsFirmwareDocumented(invalid), $"Ambiguous or unsupported firmware '{invalid}' must be rejected.");
    Assert(WingOscClient.IsPrivateIPv4(IPAddress.Parse("192.168.1.62")), "Private LAN addresses should be accepted.");
    Assert(!WingOscClient.IsPrivateIPv4(IPAddress.Parse("203.0.113.10")), "Public addresses must be rejected.");
}

static void AsioDriverThreadAffinity()
{
    if (!OperatingSystem.IsWindows()) return;
    Assert(new NAudio.Wave.AsioRecordingOptions().SampleRate is null,
        "Recording must retain the driver's current sample rate.");
    using var driverThread = new AsioDriverThread();
    var first = driverThread.InvokeAsync(() => (Environment.CurrentManagedThreadId, Thread.CurrentThread.GetApartmentState()))
        .GetAwaiter().GetResult();
    var second = driverThread.InvokeAsync(() => (Environment.CurrentManagedThreadId, Thread.CurrentThread.GetApartmentState()))
        .GetAwaiter().GetResult();
    Assert(first == second && first.Item2 == ApartmentState.STA, "Driver operations must share a dedicated STA thread.");
    AssertThrows<InvalidOperationException>(() => driverThread.InvokeAsync<int>(() => throw new InvalidOperationException("Synthetic failure"))
        .GetAwaiter().GetResult());
    Assert(driverThread.InvokeAsync(() => Environment.CurrentManagedThreadId).GetAwaiter().GetResult() == first.Item1,
        "A failed driver operation must not kill the lifecycle thread.");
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
    var inverted = window.Stereo(1, 2).Measurement;
    Assert(Math.Abs(inverted.Correlation!.Value + 1) < 0.0001 &&
        inverted.MidRms < 1e-10 && Math.Abs(inverted.SideRms - inverted.LeftRms) < 1e-10 &&
        inverted.LeftPeak > 0.99 && inverted.RightPeak > 0.99,
        "Inverted stereo signals must cancel in mono and remain in side.");
    var inPhase = DSPAnalysisEngine.AnalyzeStereo(new float[] { 0.5f, -0.5f }, new float[] { 0.5f, -0.5f });
    Assert(inPhase.Correlation == 1 && inPhase.LeftPeak == 0.5 && inPhase.RightPeak == 0.5 &&
        inPhase.MidRms == 0.5 && inPhase.SideRms == 0, "In-phase stereo must remain in mono.");
    var oneSide = DSPAnalysisEngine.AnalyzeStereo(new float[] { 0.5f }, new float[] { 0 });
    Assert(oneSide.Correlation is null && oneSide.MidRms == 0.25 && oneSide.SideRms == 0.25,
        "One-sided audio has undefined correlation and equal mid/side energy.");
    AssertThrows<ArgumentException>(() => window.Stereo(1, 1));
    window.Append(new float[size * 2], DateTimeOffset.UtcNow);
    Assert(window.Stereo(1, 2).Measurement.Correlation is null, "Silence has undefined correlation.");
    window.Append(input, DateTimeOffset.UtcNow - TimeSpan.FromSeconds(3));
    AssertThrows<InvalidOperationException>(() => window.Spectrum(1));
    window.Append(input, DateTimeOffset.UtcNow + TimeSpan.FromSeconds(3));
    AssertThrows<InvalidOperationException>(() => window.Spectrum(1));
}

static void CaptureGaps()
{
    var now = DateTimeOffset.UtcNow;
    Assert(!CaptureContinuity.HasGap(0, 1, default, now, 256, 48000) &&
        !CaptureContinuity.HasGap(1, 2, now, now.AddMilliseconds(10), 256, 48000),
        "A first or normally timed consecutive block must not be a gap.");
    Assert(CaptureContinuity.HasGap(1, 3, now, now.AddMilliseconds(10), 256, 48000) &&
        CaptureContinuity.HasGap(1, 2, now, now.AddSeconds(1), 256, 48000) &&
        CaptureContinuity.HasGap(1, 2, now, now.AddMilliseconds(-1), 256, 48000),
        "Dropped blocks, long callback pauses and reversed timestamps must reset analysis.");
    Assert(!CaptureContinuity.HasGap(1, 2, now, now.AddSeconds(1), 48000, 48000),
        "A long buffer must be given an appropriate arrival tolerance.");
    var measurement = DSPAnalysisEngine.Analyze(new float[] { 0.1f });
    var state = new AudioCaptureState(true, "Synthetic", 48000, 1, 1, 1, null, now,
        new[] { measurement }, Array.Empty<AudioAdvice>(), null, null, Guid.NewGuid(), 0, true);
    Assert(!state.IsFreshAt(now) && (state with { ContinuityPending = false }).IsFreshAt(now),
        "A queue overrun must make capture unavailable until the missing sequence is passed.");
}

static void SimultaneousAdvice()
{
    var accumulator = new AudioAdviceAccumulator(3);
    var time = DateTimeOffset.UtcNow;
    var first = DSPAnalysisEngine.AnalyzeInterleaved(new float[] { 1, 0.1f, 0.6f }, 3);
    Assert(accumulator.Add(first, time, 1) is null, "Advice should wait for a complete interval.");
    var later = DSPAnalysisEngine.AnalyzeInterleaved(new float[] { 0, 0, 0 }, 3);
    var advice = accumulator.Add(later, time.AddSeconds(1), 1)!;
    Assert(advice.Count == 2 && advice[0].Input == 1 && advice[0].Severity == "HIGH" &&
        advice[1].Input == 3 && advice[1].Severity == "WARNING",
        "Transient issues on separate unselected channels must both be retained and prioritized.");
    Assert(accumulator.Add(later, time.AddSeconds(2), 1)!.Count == 0, "Previous interval advice must clear.");
    var levels = new[] { -6.1, -5.9, -3.1, -2.9 }
        .Select(level => (float)Math.Pow(10, level / 20)).ToArray();
    var boundary = new AudioAdviceAccumulator(4);
    var measured = DSPAnalysisEngine.AnalyzeInterleaved(levels, 4);
    boundary.Add(measured, time, 1);
    var warnings = boundary.Add(measured, time.AddSeconds(1), 1)!;
    Assert(!warnings.Any(item => item.Input == 1 && item.Kind == "PEAK") &&
        warnings.Single(item => item.Input == 2).Severity == "WARNING" &&
        warnings.Single(item => item.Input == 3).Severity == "WARNING" &&
        warnings.Single(item => item.Input == 4).Severity == "HIGH",
        "Warning and critical peak thresholds must distinguish -6 dBFS and -3 dBFS.");
}

static void StereoLoudness()
{
    const int rate = 48000;
    var window = new KWeightedLoudness(2, rate);
    var mapping = new AudioMappingConfiguration("Synthetic", Array.Empty<AudioMapping>());
    window.SetStreamInputs(1, 2, mapping);
    var now = DateTimeOffset.UtcNow;
    AssertThrows<InvalidOperationException>(() => window.Stereo(1, 2, now));
    var samples = new float[rate * 3 * 2];
    for (var i = 0; i < rate * 3; i++)
        samples[i * 2] = (float)Math.Sin(2 * Math.PI * 997 * i / rate);
    window.Append(samples.AsSpan(0, 10200), now);
    var waiting = window.Stereo(1, 2, now);
    Assert(!waiting.MomentaryReady && !waiting.ShortTermReady, "Incomplete windows must not report loudness.");
    window.Append(samples.AsSpan(10200), now);
    var measurement = window.Stereo(1, 2, now, mapping);
    Assert(measurement.MomentaryReady && measurement.ShortTermReady &&
        measurement.IntegratedReady && measurement.IntegratedSeconds == 3 &&
        measurement.InterpolatedPeakReady && Math.Abs(measurement.InterpolatedPeakDbfs!.Value) < 0.05 &&
        Math.Abs(measurement.MomentaryLufs!.Value + 3.01) < 0.05 &&
        Math.Abs(measurement.ShortTermLufs!.Value + 3.01) < 0.05 &&
        Math.Abs(measurement.IntegratedLufs!.Value + 3.01) < 0.05,
        "A 0 dBFS 997 Hz tone on one stereo channel must measure approximately -3.01 LUFS.");
    AssertThrows<InvalidOperationException>(() => window.Stereo(1, 2, now.AddSeconds(3)));
    AssertThrows<InvalidOperationException>(() => window.Stereo(1, 2, now.AddSeconds(-1)));
    AssertThrows<ArgumentException>(() => window.Stereo(1, 1, now));
    AssertThrows<NotSupportedException>(() => new KWeightedLoudness(2, 44100));
    AssertThrows<ArgumentException>(() => window.Append(new float[] { float.NaN, 0 }, now));
    for (var i = 0; i < rate * 3; i++)
        samples[i * 2 + 1] = -samples[i * 2];
    window.Append(samples, now);
    var stereo = window.Stereo(1, 2, now);
    Assert(Math.Abs(stereo.ShortTermLufs!.Value) < 0.05,
        "Two equal-power stereo inputs must sum by power even when opposite in phase.");
    var silence = new KWeightedLoudness(2, rate);
    silence.SetStreamInputs(1, 2, mapping);
    silence.Append(new float[rate * 3 * 2], now);
    var quiet = silence.Stereo(1, 2, now, mapping);
    Assert(quiet.MomentaryReady && quiet.ShortTermReady && quiet.IntegratedReady && quiet.InterpolatedPeakReady &&
        quiet.MomentaryLufs is null && quiet.ShortTermLufs is null && quiet.IntegratedLufs is null &&
        quiet.InterpolatedPeakDbfs is null,
        "Silence must be distinguished from an incomplete window without serializing infinity.");
    var changed = new AudioMappingConfiguration("Synthetic", Array.Empty<AudioMapping>());
    window.SetStreamInputs(1, 2, changed);
    Assert(!window.Stereo(1, 2, now, changed).IntegratedReady &&
        !window.Stereo(1, 2, now, mapping).IntegratedReady &&
        !window.Stereo(1, 2, now, changed).InterpolatedPeakReady,
        "A new mapping must reset integration and prevent attribution to the old mapping.");
    window.Append(new float[(rate + rate / 5) * 2], now);
    var resetPeak = window.Stereo(1, 2, now, changed);
    Assert(resetPeak.InterpolatedPeakReady && resetPeak.InterpolatedPeakDbfs is null,
        "A new mapped silence window must not retain an earlier peak.");
    var gated = new KWeightedLoudness(2, rate);
    gated.SetStreamInputs(1, 2, mapping);
    var program = new float[rate * 6 * 2];
    for (var i = 0; i < rate * 6; i++)
        program[i * 2] = (float)((i < rate * 3 ? 0.1 : 0.001) * Math.Sin(2 * Math.PI * 997 * i / rate));
    gated.Append(program, now);
    Assert(Math.Abs(gated.Stereo(1, 2, now, mapping).IntegratedLufs!.Value + 23.01) < 0.5,
        "Relative gating must exclude quiet sections well below the programme level.");
    var belowGate = new KWeightedLoudness(2, rate);
    belowGate.SetStreamInputs(1, 2, mapping);
    for (var i = 0; i < rate * 3; i++)
        samples[i * 2] = (float)(0.00001 * Math.Sin(2 * Math.PI * 997 * i / rate));
    for (var i = 0; i < rate * 3; i++) samples[i * 2 + 1] = 0;
    belowGate.Append(samples, now);
    Assert(belowGate.Stereo(1, 2, now, mapping).IntegratedLufs is null,
        "Signals below the absolute -70 LUFS gate must not be reported as gated loudness.");
}

static void SyntheticLoudnessRange()
{
    const int rate = 48000;
    var window = new KWeightedLoudness(2, rate);
    var mapping = new AudioMappingConfiguration("Synthetic", Array.Empty<AudioMapping>());
    window.SetStreamInputs(1, 2, mapping);
    var timestamp = DateTimeOffset.UtcNow;
    var chunk = new float[rate / 10 * 2];
    for (var part = 0; part < 400; part++)
    {
        var amplitude = part < 200 ? 0.1 : Math.Pow(10, -30d / 20);
        for (var frame = 0; frame < rate / 10; frame++)
        {
            var sample = (float)(amplitude * Math.Sin(2 * Math.PI * 1000 * (part * rate / 10 + frame) / rate));
            chunk[frame * 2] = chunk[frame * 2 + 1] = sample;
        }
        window.Append(chunk, timestamp);
    }
    var result = window.Stereo(1, 2, timestamp, mapping);
    Assert(result.RangeReady && result.RangeLu.HasValue && Math.Abs(result.RangeLu.Value - 10) < 1,
        "Two equal-duration tones 10 dB apart should give approximately 10 LU.");
    var nextMapping = mapping with { Revision = Guid.NewGuid() };
    window.SetStreamInputs(1, 2, nextMapping);
    Assert(!window.Stereo(1, 2, timestamp, nextMapping).RangeReady,
        "Loudness range must reset with mapping changes.");
    var silent = new KWeightedLoudness(2, rate);
    silent.SetStreamInputs(1, 2, mapping);
    silent.Append(new float[rate * 3 * 2], timestamp);
    var quiet = silent.Stereo(1, 2, timestamp, mapping);
    Assert(quiet.RangeReady && quiet.RangeLu is null, "Silence must not become a numerical loudness range.");
}

static void SyntheticQueueStability()
{
    const int channels = 48, rate = 48000, frames = 480, iterations = 6000;
    var queue = System.Threading.Channels.Channel.CreateBounded<(long Sequence, DateTimeOffset At)>(
        new System.Threading.Channels.BoundedChannelOptions(4) { FullMode = System.Threading.Channels.BoundedChannelFullMode.Wait });
    var samples = new float[frames * channels];
    for (var frame = 0; frame < frames; frame++)
        for (var input = 0; input < channels; input++)
            samples[frame * channels + input] = (float)(0.1 * Math.Sin(2 * Math.PI * 1000 * frame / rate));
    var origin = DateTimeOffset.UtcNow.AddMinutes(-2);
    var window = new AudioWindow(channels, rate);
    var loudness = new KWeightedLoudness(channels, rate);
    var accumulator = new AudioAdviceAccumulator(channels);
    long sequence = 0, previous = 0;
    var priorTime = origin;
    var dropped = 0;
    var gaps = 0;
    var processed = 0;
    var maxDepth = 0;
    var shift = TimeSpan.Zero;
    var timer = System.Diagnostics.Stopwatch.StartNew();
    for (var iteration = 0; iteration < iterations; iteration++)
    {
        if (iteration == iterations / 2)
        {
            window = new AudioWindow(channels, rate);
            loudness = new KWeightedLoudness(channels, rate);
            accumulator = new AudioAdviceAccumulator(channels);
            previous = 0;
        }
        if (iteration > 0 && iteration % 1000 == 0) shift += TimeSpan.FromSeconds(1);
        var burst = iteration > 0 && iteration % 400 == 0 ? 6 : 1;
        for (var item = 0; item < burst; item++)
        {
            var next = ++sequence;
            if (!queue.Writer.TryWrite((next, origin.AddMilliseconds(next * 10) + shift))) dropped++;
            maxDepth = Math.Max(maxDepth, queue.Reader.Count);
        }
        while (queue.Reader.TryRead(out var block))
        {
            if (CaptureContinuity.HasGap(previous, block.Sequence, priorTime, block.At, frames, rate))
            {
                gaps++;
                window = new AudioWindow(channels, rate);
                loudness = new KWeightedLoudness(channels, rate);
                accumulator = new AudioAdviceAccumulator(channels);
            }
            previous = block.Sequence;
            priorTime = block.At;
            var measured = DSPAnalysisEngine.AnalyzeInterleaved(samples, channels);
            Assert(measured.Count == channels && measured.All(value => !value.IsSilent),
                "Each simulated block must retain all 48 active inputs.");
            window.Append(samples, DateTimeOffset.UtcNow);
            loudness.Append(samples, DateTimeOffset.UtcNow);
            _ = accumulator.Add(measured, block.At, frames, new PeakThresholds(-6, -3));
            processed++;
            if (processed % 1000 == 0)
                Assert(window.SpectralBalance().Summaries.Count == channels, "Synthetic FFT must include all inputs.");
        }
    }
    timer.Stop();
    Assert(dropped > 0 && gaps > 0 && maxDepth == 4 && processed > iterations,
        "Deliberate overload and discontinuities must remain bounded and observable.");
    Console.WriteLine($"Synthetic queue exercise: {processed} blocks, {dropped} deliberate drops, {gaps} gap resets, reconnect at midpoint; {timer.Elapsed.TotalSeconds:F1}s wall time for >60s synthetic audio. Not an ASIO or real-time test.");
}

static void LoudnessTiming()
{
    const int channels = 48;
    var samples = new float[48000 * channels];
    for (var frame = 0; frame < 48000; frame++)
        for (var channel = 0; channel < channels; channel++)
            samples[frame * channels + channel] = 0.1f * (float)Math.Sin(2 * Math.PI * 997 * frame / 48000);
    var window = new KWeightedLoudness(channels, 48000);
    window.SetStreamInputs(1, 2, new AudioMappingConfiguration("Synthetic", Array.Empty<AudioMapping>()));
    var timer = System.Diagnostics.Stopwatch.StartNew();
    window.Append(samples, DateTimeOffset.UtcNow);
    timer.Stop();
    Console.WriteLine($"Synthetic 48-input K-weighting and two-input interpolation: {timer.Elapsed.TotalMilliseconds:F0} ms per second; not hardware performance");
}

static void InterSamplePeaks()
{
    const int rate = 48000;
    foreach (var frequency in new[] { 997d, 6000d, 12000d, 18000d, 20000d })
    {
        foreach (var phase in new[] { 0d, Math.PI / 4, Math.PI / 7 })
        {
            var meter = new InterpolatedPeak();
            double maximum = 0, sampledMaximum = 0;
            for (var frame = 0; frame < rate / 4; frame++)
            {
                var sample = (float)(0.9 * Math.Sin(2 * Math.PI * frequency * frame / rate + phase));
                if (frame > 48) sampledMaximum = Math.Max(sampledMaximum, Math.Abs(sample));
                var estimate = meter.Add(sample);
                if (frame > 96 && estimate.HasValue) maximum = Math.Max(maximum, estimate.Value);
            }
            Assert(maximum + 0.00001 >= sampledMaximum &&
                maximum <= 0.91 && maximum >= 0.9 * Math.Pow(10, -0.65 / 20),
                $"Interpolated peak is outside the expected tolerance for {frequency} Hz.");
            if (frequency == 12000 && phase == Math.PI / 4)
                Assert(maximum > sampledMaximum * 1.3, "Interpolation should detect an inter-sample peak.");
        }
    }
    AssertThrows<ArgumentException>(() => new InterpolatedPeak().Add(float.NaN));
}

static void DynamicsAdvice()
{
    var accumulator = new AudioAdviceAccumulator(2);
    var time = DateTimeOffset.UtcNow;
    var first = DSPAnalysisEngine.AnalyzeInterleaved(new float[] { 0.1f, 0 }, 2);
    var later = DSPAnalysisEngine.AnalyzeInterleaved(new float[] { 0.4f, 0, 0.4f, 0, 0.4f, 0 }, 2);
    Assert(accumulator.Add(first, time, 1) is null, "Dynamics must wait for the full interval.");
    var advice = accumulator.Add(later, time.AddSeconds(1), 3)!;
    Assert(advice.Count == 1 && advice[0].Input == 1 && advice[0].Severity == "INFO" &&
        advice[0].Message.Contains("crest factor 1.2 dB", StringComparison.Ordinal) &&
        advice[0].Message.Contains("naturally dense", StringComparison.Ordinal),
        "Frame-weighted RMS should yield a cautious observation for the dense input, not silence.");
    AssertThrows<ArgumentOutOfRangeException>(() => accumulator.Add(first, time, 0));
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
    var processing = new List<ReadOnlyChannelProcessing>();
    var timer = System.Diagnostics.Stopwatch.StartNew();
    var address = IPAddress.Parse("192.168.1.62");
    var channels = Enumerable.Range(1, 40).ToArray();
    client.ReadPrioritizedMonitoringPassAsync(address, channels, channels.Take(20).ToArray(),
        snapshots.Add, processing.Add, CancellationToken.None).GetAwaiter().GetResult();
    var firstPass = timer.Elapsed;
    client.ReadPrioritizedMonitoringPassAsync(address, channels, channels.Skip(20).ToArray(),
        snapshots.Add, processing.Add, CancellationToken.None).GetAwaiter().GetResult();
    timer.Stop();
    Assert(client.Discoveries == 2 && client.Queries == 560 && snapshots.Count == 80 && processing.Count == 40,
        "Two prioritized passes must read all basic fields twice and all processing fields once.");
    Assert(firstPass >= TimeSpan.FromSeconds(13.95) && timer.Elapsed >= TimeSpan.FromSeconds(27.95),
        "The synthetic passes must respect minimum query pacing.");
    Assert(processing.Select(item => item.Channel).SequenceEqual(channels),
        "The two processing batches must cover every selected channel.");
    Assert(snapshots.Take(40).Select(item => item.Channel).SequenceEqual(channels) &&
        snapshots.Skip(40).Select(item => item.Channel).SequenceEqual(channels),
        "Each prioritized pass must read every basic channel first.");
    Assert(snapshots.All(snapshot => snapshot.NameRetrievedAt <= snapshot.FaderRetrievedAt &&
        snapshot.FaderRetrievedAt <= snapshot.MuteRetrievedAt), "Each field must retain its own retrieval time.");
    Assert(processing.All(item => item.InputGroup.Value == "A" && item.InputIndex.Value == 4 &&
        item.EqEnabled.Value && item.EqModel.Value == "STD" && !item.DynamicsEnabled.Value &&
        item.DynamicsModel.Value == "COMP" && item.LowCutEnabled?.Value == true && item.LowCutFrequencyHz?.Value == 80 &&
        item.InputGroup.RetrievedAt <= item.InputIndex.RetrievedAt &&
        item.InputIndex.RetrievedAt <= item.EqEnabled.RetrievedAt && item.EqEnabled.RetrievedAt <= item.EqModel.RetrievedAt &&
        item.EqModel.RetrievedAt <= item.DynamicsEnabled.RetrievedAt &&
        item.DynamicsEnabled.RetrievedAt <= item.DynamicsModel.RetrievedAt &&
        item.DynamicsModel.RetrievedAt <= item.LowCutEnabled?.RetrievedAt &&
        item.LowCutEnabled?.RetrievedAt <= item.LowCutFrequencyHz?.RetrievedAt),
        "Processing data must retain each documented value and its own retrieval time.");
    var basicInterval = snapshots[40].RetrievedAt - snapshots[0].RetrievedAt;
    Console.WriteLine($"Synthetic 40-channel priority pass: {firstPass.TotalSeconds:F2}s; basic refresh: {basicInterval.TotalSeconds:F2}s; complete processing: {timer.Elapsed.TotalSeconds:F2}s (not hardware performance)");
    var fastClient = new SyntheticWingClient { CompleteDump = true };
    var fastDumps = new List<ReadOnlyChannelDump>();
    var fastTimer = System.Diagnostics.Stopwatch.StartNew();
    fastClient.ReadPrioritizedMonitoringPassAsync(address, channels, channels.Take(20).ToArray(),
        _ => { }, _ => { }, CancellationToken.None, fastDumps.Add, (_, _) =>
            throw new InvalidOperationException("Unexpected fallback in synthetic node timing.")).GetAwaiter().GetResult();
    var fastFirstPass = fastTimer.Elapsed;
    fastClient.ReadPrioritizedMonitoringPassAsync(address, channels, channels.Skip(20).ToArray(),
        _ => { }, _ => { }, CancellationToken.None, fastDumps.Add, (_, _) =>
            throw new InvalidOperationException("Unexpected fallback in synthetic node timing.")).GetAwaiter().GetResult();
    fastTimer.Stop();
    Assert(fastClient.Queries == 240 && fastClient.DumpQueries == 40 &&
        fastDumps.Select(dump => dump.Channel).Distinct().Count() == 40 &&
        fastTimer.Elapsed >= TimeSpan.FromSeconds(14), "Node passes must remain paced and read every channel.");
    Console.WriteLine($"Synthetic 40-channel node priority pass: {fastFirstPass.TotalSeconds:F2}s; complete processing: {fastTimer.Elapsed.TotalSeconds:F2}s (not hardware performance).");
    AssertThrows<ArgumentException>(() => client.ReadPrioritizedMonitoringPassAsync(address, channels, new[] { 41 },
        _ => { }, _ => { }, CancellationToken.None).GetAwaiter().GetResult());
}

static void ConsoleProcessingValidation()
{
    var address = IPAddress.Parse("192.168.1.62");
    var identity = new WingIdentity(address.ToString(), "Synthetic", "WING", "TEST", "3.1.3");
    var effective = new SyntheticWingClient { EffectiveMute = 2 };
    var reading = effective.ReadChannelAsync(address, identity, 1, CancellationToken.None).GetAwaiter().GetResult();
    Assert(reading.Muted && reading.EffectiveMute == 2, "Effective mute code 2 must be preserved.");
    AssertThrows<InvalidDataException>(() =>
        new SyntheticWingClient { EffectiveMute = 3 }.ReadChannelAsync(address, identity, 1, CancellationToken.None).GetAwaiter().GetResult());
    AssertThrows<InvalidDataException>(() =>
        new SyntheticWingClient { EffectiveFader = 11 }.ReadChannelAsync(address, identity, 1, CancellationToken.None).GetAwaiter().GetResult());
    var badSwitch = new SyntheticWingClient { InvalidSwitch = true };
    AssertThrows<InvalidDataException>(() =>
        badSwitch.ReadProcessingAsync(address, identity, 1, CancellationToken.None).GetAwaiter().GetResult());
    var badIndex = new SyntheticWingClient { InvalidIndex = true };
    AssertThrows<InvalidDataException>(() =>
        badIndex.ReadProcessingAsync(address, identity, 1, CancellationToken.None).GetAwaiter().GetResult());
    var malformed = new SyntheticWingClient { InvalidIntegerResponse = true };
    AssertThrows<InvalidDataException>(() =>
        malformed.ReadProcessingAsync(address, identity, 1, CancellationToken.None).GetAwaiter().GetResult());
    var badFrequency = new SyntheticWingClient { InvalidFrequency = true };
    AssertThrows<InvalidDataException>(() =>
        badFrequency.ReadProcessingAsync(address, identity, 1, CancellationToken.None).GetAwaiter().GetResult());
    var wrongIdentity = identity with { IpAddress = "192.168.1.63" };
    AssertThrows<InvalidDataException>(() =>
        badIndex.ReadProcessingAsync(address, wrongIdentity, 1, CancellationToken.None).GetAwaiter().GetResult());
    AssertThrows<NotSupportedException>(() =>
        badIndex.ReadProcessingAsync(address, identity with { Firmware = "unknown" }, 1, CancellationToken.None).GetAwaiter().GetResult());
    var unavailable = new SyntheticWingClient { FailProcessing = true };
    var basics = new List<ReadOnlyChannelSnapshot>();
    AssertThrows<System.Net.Sockets.SocketException>(() =>
        unavailable.ReadMonitoringCycleAsync(address, new[] { 1, 2 }, basics.Add, _ => { }, CancellationToken.None)
            .GetAwaiter().GetResult());
    Assert(basics.Select(item => item.Channel).SequenceEqual(new[] { 1, 2 }),
        "A processing query failure must not prevent the preceding all-channel basic pass.");
}

static void ConsoleFieldFreshness()
{
    var store = new ConsoleStateStore();
    var now = DateTimeOffset.UtcNow;
    store.Save("192.168.1.1", new ReadOnlyChannelSnapshot(1, "A", -3, false, now, "WING", "UNVERIFIED",
        now, now - TimeSpan.FromMinutes(1), now - TimeSpan.FromMinutes(1)));
    using var context = JsonDocument.Parse(store.CreatePromptContext("192.168.1.1", now.AddMinutes(-2), new[] { 1 }));
    var channel = context.RootElement.GetProperty("channels")[0];
    Assert(channel.GetProperty("nameFreshness").GetString() == "CURRENT" &&
        channel.GetProperty("faderFreshness").GetString() == "STALE" &&
        channel.GetProperty("muteFreshness").GetString() == "STALE" &&
        channel.GetProperty("freshness").GetString() == "STALE",
        "Each field needs independent freshness.");
    var processing = new ReadOnlyChannelProcessing(1, new("AES50A", now), new(1, now), new(true, now),
        new("STD", now - TimeSpan.FromMinutes(1)), new(false, now), new("COMP", now), "WING", "UNVERIFIED");
    store.SaveProcessing("192.168.1.1", processing);
    using var processingContext = JsonDocument.Parse(store.CreatePromptContext("192.168.1.1", now.AddMinutes(-2), new[] { 1 }));
    var observed = processingContext.RootElement.GetProperty("processing")[0];
    Assert(observed.GetProperty("eqEnabled").GetProperty("freshness").GetString() == "CURRENT" &&
        observed.GetProperty("eqModel").GetProperty("freshness").GetString() == "STALE",
        "Processing fields must have independent freshness in chat context.");
}

static void ConsoleDisconnectRetry()
{
    var client = new SyntheticWingClient { FailOnce = true };
    var store = new ConsoleStateStore();
    var monitor = new ConsoleMonitor(store, () => client);
    try
    {
        monitor.StartAsync(IPAddress.Parse("192.168.1.62"), new[] { 1 }, CancellationToken.None).GetAwaiter().GetResult();
        Assert(monitor.Status.StartedAt.HasValue, "Monitoring must record its start time for current-session freshness.");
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
    Assert(advice.Count == 1 && advice[0].Input == 1 && advice[0].Severity == "INFO" && advice[0].Kind == "LOW_FREQUENCY",
        "Only the bass-dominated audible input should receive cautious informational advice.");
}

static void SustainedToneAdvice()
{
    const int size = AudioWindow.WindowSize;
    const int rate = 48000;
    var tone = Enumerable.Range(0, size).Select(i =>
        0.3f * (float)Math.Sin(2 * Math.PI * 996.09375 * i / rate)).ToArray();
    var otherTone = Enumerable.Range(0, size).Select(i =>
        0.3f * (float)Math.Sin(2 * Math.PI * 1992.1875 * i / rate)).ToArray();
    var one = DSPAnalysisEngine.AnalyzeSpectralBalance(tone, rate);
    var other = DSPAnalysisEngine.AnalyzeSpectralBalance(otherTone, rate);
    var silence = DSPAnalysisEngine.AnalyzeSpectralBalance(new float[size], rate);
    var tracker = new SustainedToneTracker(2);
    var now = DateTimeOffset.UtcNow;
    Assert(tracker.Evaluate(new[] { one, silence }, now).Count == 0 &&
        tracker.Evaluate(new[] { one, silence }, now.AddSeconds(1)).Count == 0,
        "A tone must persist across three windows before an observation.");
    var result = tracker.Evaluate(new[] { one, silence }, now.AddSeconds(2));
    Assert(result.Count == 1 && result[0].Input == 1 && result[0].Severity == "INFO" &&
        result[0].Message.Contains("does not establish feedback", StringComparison.Ordinal),
        "Persistent narrow-band energy should produce a cautious observation for the correct input.");
    Assert(tracker.Evaluate(new[] { other, silence }, now.AddSeconds(3)).Count == 0 &&
        tracker.Evaluate(new[] { other, silence }, now.AddSeconds(8)).Count == 0,
        "Changed frequencies and interrupted measurements must reset persistence.");
    var growth = new SustainedToneTracker(1);
    var starting = one with { RmsDbfs = -30, DominantFraction = 0.5 };
    growth.Evaluate(new[] { starting }, now);
    Assert(!growth.Evaluate(new[] { starting with { RmsDbfs = -28 } }, now.AddSeconds(1))
        .Any(item => item.Kind == "POSSIBLE_FEEDBACK_GROWTH"), "Two windows are insufficient.");
    Assert(growth.Evaluate(new[] { starting with { RmsDbfs = -25 } }, now.AddSeconds(2))
        .Any(item => item.Kind == "POSSIBLE_FEEDBACK_GROWTH" && item.Confidence == "LOW for feedback"),
        "A growing stable tone needs a cautious, low-confidence observation.");
    Assert(!growth.Evaluate(new[] { starting with { RmsDbfs = -20 } }, now.AddSeconds(8))
        .Any(item => item.Kind == "POSSIBLE_FEEDBACK_GROWTH"), "A timing gap must reset growth.");
}

static void SpectralOverlap()
{
    const int size = AudioWindow.WindowSize;
    const int rate = 48000;
    var tone = Enumerable.Range(0, size).Select(i =>
        0.3f * (float)Math.Sin(2 * Math.PI * 996.09375 * i / rate)).ToArray();
    var otherTone = Enumerable.Range(0, size).Select(i =>
        0.3f * (float)Math.Sin(2 * Math.PI * 1992.1875 * i / rate)).ToArray();
    var one = DSPAnalysisEngine.AnalyzeSpectralBalance(tone, rate);
    var other = DSPAnalysisEngine.AnalyzeSpectralBalance(otherTone, rate);
    var silence = DSPAnalysisEngine.AnalyzeSpectralBalance(new float[size], rate);
    var observations = SpectralOverlapAdvice.Evaluate(new[] { one, other, one, silence }, DateTimeOffset.UtcNow);
    Assert(observations.Count == 1 && observations[0].Input == 1 &&
        observations[0].Message.Contains("Inputs 1 and 3", StringComparison.Ordinal) &&
        observations[0].Message.Contains("does not prove masking", StringComparison.Ordinal),
        "Only simultaneous nearby frequencies should produce a cautious overlap observation.");
    var quiet = one with { RmsDbfs = one.RmsDbfs - 20 };
    Assert(SpectralOverlapAdvice.Evaluate(new[] { one, quiet }, DateTimeOffset.UtcNow).Count == 0,
        "Very different levels should not trigger the overlap heuristic.");
    Assert(SpectralOverlapAdvice.Evaluate(Enumerable.Repeat(one, 48).ToArray(), DateTimeOffset.UtcNow).Count == 8,
        "Overlap observations must be bounded for large input counts.");
}

static void SpectralTiming()
{
    const int channels = 48;
    const int size = AudioWindow.WindowSize;
    const int rate = 48000;
    var samples = new float[size * channels];
    for (var frame = 0; frame < size; frame++)
        for (var channel = 0; channel < channels; channel++)
            samples[frame * channels + channel] = 0.2f *
                (float)Math.Sin(2 * Math.PI * (30 + channel * 3) * frame / size);
    var window = new AudioWindow(channels, rate);
    var tracker = new SustainedToneTracker(channels);
    var times = new List<double>();
    var now = DateTimeOffset.UtcNow;
    for (var i = 0; i < 3; i++)
    {
        window.Append(samples, DateTimeOffset.UtcNow);
        var timer = System.Diagnostics.Stopwatch.StartNew();
        var snapshot = window.SpectralBalance();
        SpectralAdvice.Evaluate(snapshot.Summaries, now.AddSeconds(i));
        tracker.Evaluate(snapshot.Summaries, now.AddSeconds(i));
        SpectralOverlapAdvice.Evaluate(snapshot.Summaries, now.AddSeconds(i));
        timer.Stop();
        Assert(snapshot.Summaries.Count == channels, "Every synthetic input must be analyzed.");
        times.Add(timer.Elapsed.TotalMilliseconds);
    }
    Console.WriteLine($"Synthetic 48-input FFT/advice: mean {times.Average():F0} ms, max {times.Max():F0} ms; not hardware performance");
}

static void SyntheticDemoAdvice()
{
    var first = DemoAdviceProvider.Create(DateTimeOffset.FromUnixTimeSeconds(1000));
    var second = DemoAdviceProvider.Create(DateTimeOffset.FromUnixTimeSeconds(1001));
    Assert(first.Source.Contains("SIMULATED", StringComparison.Ordinal), "Demo must be labeled simulated.");
    Assert(first.Advice.Count >= 3 && first.Advice[0].Input == 2 && first.Advice[0].Severity == "HIGH" &&
        first.Advice[1].Input == 7 && first.Advice[1].Severity == "HIGH" &&
        first.Advice.Any(item => item.Input == 11 && item.Severity == "INFO") &&
        first.Advice.Any(item => item.Message.Contains("Inputs 7 and 12", StringComparison.Ordinal)),
        "Demo must generate prioritized advice for multiple unselected inputs.");
    Assert(first.Advice.All(item => item.Source.Contains("SIMULATED", StringComparison.Ordinal)),
        "Every demo observation must be marked simulated.");
    Assert(first.Advice.All(item => !string.IsNullOrEmpty(item.Evidence) &&
        !string.IsNullOrEmpty(item.Interpretation) && !string.IsNullOrEmpty(item.SuggestedAction) &&
        !string.IsNullOrEmpty(item.Confidence) && !string.IsNullOrEmpty(item.Verification)),
        "Each observation must explain its evidence, uncertainty, action and verification.");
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

static void CsvReportSafety()
{
    var now = DateTimeOffset.UtcNow;
    var measurement = DSPAnalysisEngine.Analyze(new float[] { 0.1f, -0.1f });
    var audio = new AudioCaptureState(true, "Synthetic", 48000, 1, 2, 0, null,
        now, new[] { measurement }, Array.Empty<AudioAdvice>(), null, null);
    var mapping = new AudioMappingConfiguration("Synthetic", new[]
    {
        new AudioMapping(1, "Channel", 1, "  =1+1", "Lead Vocal")
    });
    var observations = new[]
    {
        new ConsoleObservation("192.168.1.2", new ReadOnlyChannelSnapshot(1, "@SUM(A1)", -3, false,
            now, "OSC", "hardware unverified"))
    };
    var csv = CsvReport.Create(now, audio, mapping, observations, Array.Empty<ConsoleProcessingObservation>(),
        Array.Empty<ConsoleChange>(), Array.Empty<AudioHistoryEntry>());
    Assert(csv.Contains("\"'  =1+1\"", StringComparison.Ordinal) &&
        csv.Contains("\"'@SUM(A1)\"", StringComparison.Ordinal), "Spreadsheet formulas must be neutralized.");
    Assert(csv.Contains("\"effective fader\",\"-3\",\"dB\"", StringComparison.Ordinal),
        "Numeric negative values must remain numeric.");
    Assert(csv.Contains("\"audio\",\"", StringComparison.Ordinal) && csv.Contains("\"CURRENT\"", StringComparison.Ordinal),
        "Fresh measurements must appear in the report.");
    var stale = CsvReport.Create(now.AddSeconds(3), audio, mapping, observations,
        Array.Empty<ConsoleProcessingObservation>(), Array.Empty<ConsoleChange>(), Array.Empty<AudioHistoryEntry>());
    Assert(stale.Contains("UNAVAILABLE OR STALE", StringComparison.Ordinal) &&
        !stale.Contains("Latest captured buffer.", StringComparison.Ordinal), "Stale measurements must not be reported as current.");
    using var parser = new Microsoft.VisualBasic.FileIO.TextFieldParser(new StringReader(csv));
    parser.SetDelimiters(",");
    while (!parser.EndOfData)
        Assert(parser.ReadFields()?.Length == 8, "CSV rows must contain exactly eight fields.");
}

static void AdviceLifecycle()
{
    var directory = Path.Combine(Path.GetTempPath(), $"wing-advice-{Guid.NewGuid():N}");
    var path = Path.Combine(directory, "advice.json");
    try
    {
        var tracker = new AdviceTracker(path);
        var capture = Guid.NewGuid();
        var now = DateTimeOffset.UtcNow;
        AudioAdvice Peak(int input, DateTimeOffset at, string severity = "WARNING") =>
            new(input, severity, "Measured peak; investigate.", "ASIO input samples", at, "PEAK");
        tracker.Observe(capture, "LEVEL", now, new[] { Peak(2, now), Peak(7, now) });
        var first = tracker.Entries().Single(item => item.Input == 2);
        var second = tracker.Entries().Single(item => item.Input == 7);
        tracker.SetStatus(first.Id, "ACKNOWLEDGED", now);
        tracker.SetStatus(second.Id, "MONITORING", now);
        tracker.Observe(capture, "LEVEL", now, new[] { Peak(2, now), Peak(7, now) });
        Assert(tracker.Entries().Count == 2 && tracker.Entries().Single(item => item.Id == first.Id).Status == "ACKNOWLEDGED",
            "Repeated evaluations must deduplicate and preserve acknowledgement.");
        var later = now.AddSeconds(1);
        tracker.Observe(capture, "LEVEL", later, new[] { Peak(2, later, "HIGH"), Peak(7, later) });
        Assert(tracker.Entries().Single(item => item.Id == first.Id).Status == "NEW",
            "An escalation must reopen an acknowledged warning.");
        tracker.BreakContinuity();
        tracker.Observe(capture, "LEVEL", now.AddSeconds(10), Array.Empty<AudioAdvice>());
        Assert(tracker.Entries().All(item => item.Status != "RESOLVED"),
            "An unavailable interval must not resolve observations.");
        for (var index = 11; index <= 13; index++)
            tracker.Observe(capture, "LEVEL", now.AddSeconds(index), Array.Empty<AudioAdvice>());
        Assert(tracker.Entries().All(item => item.Status == "RESOLVED"),
            "Three consecutive clear evaluations should resolve observations.");
        later = now.AddSeconds(14);
        tracker.Observe(capture, "LEVEL", later, new[] { Peak(2, later) });
        var reopened = tracker.Entries().Single(item => item.Id == first.Id);
        Assert(reopened.Status == "NEW" && reopened.Transitions.Any(item => item.Reason == "Observed again"),
            "A recurring issue must reopen with its history.");
        Assert(new AdviceTracker(path).Entries().Single(item => item.Id == first.Id).Status == "NEW",
            "Advice status and transitions must persist.");
        AssertThrows<ArgumentException>(() => tracker.Observe(capture, "LEVEL", later.AddSeconds(1),
            new[] { Peak(2, later.AddSeconds(1)) with { Source = "SIMULATED" } }));
        AssertThrows<ArgumentException>(() => tracker.SetStatus(first.Id, "INVALID", later));
        var anotherCapture = Guid.NewGuid();
        tracker.Observe(anotherCapture, "LEVEL", later.AddSeconds(1), new[] { Peak(2, later.AddSeconds(1)) });
        Assert(tracker.Entries().Count == 3, "Different capture sessions must not share observation identity.");
    }
    finally
    {
        if (File.Exists(path)) File.Delete(path);
        if (File.Exists(path + ".tmp")) File.Delete(path + ".tmp");
        if (Directory.Exists(directory)) Directory.Delete(directory);
    }
}

static void FeedbackGrowthTracking()
{
    var now = DateTimeOffset.UtcNow;
    AudioAdvice Feedback(DateTimeOffset at, double growth) => new(3, "WARNING", "A growing tone.", "ASIO input FFT",
        at, "POSSIBLE_FEEDBACK_GROWTH", Evidence: $"Relative narrow-band level proxy rose approximately {growth.ToString("F1", System.Globalization.CultureInfo.InvariantCulture)} dB");
    var feedback = Feedback(now, 4);
    var level = new AudioAdvice(2, "HIGH", "Peak.", "ASIO input samples", now, "PEAK");
    var selected = AdviceTrackingService.SelectGroupAdvice(new[] { feedback, level }, "SPECTRAL");
    Assert(selected.Length == 1 && selected[0].Kind == "POSSIBLE_FEEDBACK_GROWTH",
        "Feedback growth must be included in the spectral tracking group only.");
    var directory = Path.Combine(Path.GetTempPath(), $"wing-feedback-{Guid.NewGuid():N}");
    var path = Path.Combine(directory, "advice.json");
    try
    {
        var tracker = new AdviceTracker(path);
        var capture = Guid.NewGuid();
        tracker.Observe(capture, "SPECTRAL", now, selected);
        var initial = tracker.Entries().Single();
        var acknowledged = tracker.SetStatus(initial.Id, "ACKNOWLEDGED", now, initial.Version);
        Assert(new AdviceTracker(path).Entries().Single().Status == "ACKNOWLEDGED", "Feedback acknowledgement must survive reload.");
        tracker = new AdviceTracker(path);
        var later = now.AddSeconds(1);
        tracker.Observe(capture, "SPECTRAL", later, new[] { Feedback(later, 4.5) });
        Assert(tracker.Entries().Single().Status == "ACKNOWLEDGED", "Small changes must not reopen an acknowledgement.");
        AssertThrows<InvalidOperationException>(() => tracker.SetStatus(initial.Id, "MONITORING", later, acknowledged.Version));
        later = now.AddSeconds(2);
        tracker.Observe(capture, "SPECTRAL", later, new[] { Feedback(later, 5) });
        Assert(new AdviceTracker(path).Entries().Single().Status == "NEW", "A one-dB worsening must persist as new.");
        tracker = new AdviceTracker(path);
        tracker.Observe(capture, "SPECTRAL", later, new[] { Feedback(later, 5) });
        var current = tracker.Entries().Single();
        tracker.SetStatus(current.Id, "MONITORING", later, current.Version);
        for (var index = 3; index <= 5; index++)
            tracker.Observe(capture, "SPECTRAL", now.AddSeconds(index), Array.Empty<AudioAdvice>());
        Assert(new AdviceTracker(path).Entries().Single().Status == "RESOLVED", "Three clean windows must persist resolution.");
        tracker = new AdviceTracker(path);
        later = now.AddSeconds(6);
        tracker.Observe(capture, "SPECTRAL", later, new[] { Feedback(later, 4) });
        Assert(new AdviceTracker(path).Entries().Single().Status == "NEW", "Feedback recurrence must persist as new.");
        AudioAdvice Peak(DateTimeOffset at, string severity) => new(5, severity, "Measured peak.", "ASIO input samples",
            at, "PEAK", Evidence: "Peak -2.0 dBFS");
        tracker.Observe(capture, "LEVEL", now, new[] { Peak(now, "HIGH") });
        var peak = tracker.Entries().Single(item => item.Kind == "PEAK");
        tracker.SetStatus(peak.Id, "ACKNOWLEDGED", now, peak.Version);
        later = now.AddSeconds(1);
        tracker.Observe(capture, "LEVEL", later, new[] { Peak(later, "WARNING") });
        later = now.AddSeconds(2);
        tracker.Observe(capture, "LEVEL", later, new[] { Peak(later, "HIGH") });
        Assert(tracker.Entries().Single(item => item.Kind == "PEAK").Status == "ACKNOWLEDGED",
            "An urgent reading returning after one clean window must stay acknowledged.");
        for (var index = 3; index <= 5; index++)
        {
            later = now.AddSeconds(index);
            tracker.Observe(capture, "LEVEL", later, new[] { Peak(later, "WARNING") });
        }
        later = now.AddSeconds(6);
        tracker.Observe(capture, "LEVEL", later, new[] { Peak(later, "HIGH") });
        Assert(new AdviceTracker(path).Entries().Single(item => item.Kind == "PEAK").Status == "NEW",
            "An urgent reading recurring after three clean windows must reopen in persisted history.");
    }
    finally
    {
        if (File.Exists(path)) File.Delete(path);
        if (File.Exists(path + ".tmp")) File.Delete(path + ".tmp");
        if (Directory.Exists(directory)) Directory.Delete(directory);
    }
}

static void ConfigurablePeakThresholds()
{
    var directory = Path.Combine(Path.GetTempPath(), $"wing-advisor-settings-{Guid.NewGuid():N}");
    var path = Path.Combine(directory, "settings.json");
    try
    {
        var settings = new AdvisorSettings(path);
        Assert(settings.Get().PeakThresholds == new PeakThresholds(-6, -3), "Peak defaults must match the requested thresholds.");
        settings.Set(new AdvisorConfiguration(new PeakThresholds(-12, -8)));
        Assert(new AdvisorSettings(path).Get().PeakThresholds == new PeakThresholds(-12, -8),
            "Thresholds must survive restart.");
        AssertThrows<ArgumentException>(() => settings.Set(new AdvisorConfiguration(new PeakThresholds(-3, -6))));
        AssertThrows<ArgumentException>(() => settings.Set(new AdvisorConfiguration(new PeakThresholds(-12, double.NaN))));
        Assert(new AdvisorSettings(path).Get().PeakThresholds == new PeakThresholds(-12, -8),
            "Invalid settings must not replace saved values.");
        var now = DateTimeOffset.UtcNow;
        var level = DSPAnalysisEngine.AnalyzeInterleaved(new[] { 0.3f }, 1);
        var accumulator = new AudioAdviceAccumulator(1);
        accumulator.Add(level, now, 1, settings.Get().PeakThresholds);
        var result = accumulator.Add(level, now.AddSeconds(1), 1, settings.Get().PeakThresholds)!;
        Assert(result.Single().Severity == "WARNING" && result.Single().Message.Contains("-12.0", StringComparison.Ordinal),
            "Configured thresholds must affect advice and appear in its evidence.");
    }
    finally
    {
        if (File.Exists(path)) File.Delete(path);
        if (File.Exists(path + ".tmp")) File.Delete(path + ".tmp");
        if (Directory.Exists(directory)) Directory.Delete(directory);
    }
}

static void TimeAlignedComparisons()
{
    var time = DateTimeOffset.UtcNow;
    var session = Guid.NewGuid();
    var revision = Guid.NewGuid();
    var monitor = time.AddMinutes(-1);
    var change = new ConsoleChange("192.168.1.1", 14, "EQ model", "STD", "E88", time, time.AddSeconds(-10));
    AudioHistoryEntry Sample(DateTimeOffset at, double rms) => new(at, 48000, 256, 0,
        new[] { new HistoricalInput(2, -3, rms, 10, 0, false, 14, "UNKNOWN", "Lead Vocal") },
        session, revision, "192.168.1.1", monitor, 0);
    var before = Sample(time.AddSeconds(-15), -20);
    var after = Sample(time.AddSeconds(5), -18);
    var comparison = AudioChangeComparisons.Create(new[] { change }, new[] { before, after }).Single();
    Assert(comparison.Input == 2 && comparison.RmsDifferenceDb == 2 &&
        comparison.BeforeAt == before.ObservedAt && comparison.AfterAt == after.ObservedAt &&
        comparison.Notice.Contains("unknown time", StringComparison.Ordinal),
        "A matching pair must bracket both console reads without claiming causation.");
    foreach (var invalidAfter in new[]
    {
        after with { CaptureId = Guid.NewGuid() },
        after with { MappingRevision = Guid.NewGuid() },
        after with { Overruns = 1 },
        after with { ContinuityEpoch = 1 },
        after with { ConsoleIp = "192.168.1.2" },
        after with { MonitorStartedAt = time.AddSeconds(-2) },
        after with { ObservedAt = time.AddSeconds(21) },
        after with { BufferFrames = 512 }
    })
        Assert(AudioChangeComparisons.Create(new[] { change }, new[] { before, invalidAfter }).Single().Input is null,
            "Capture, mapping, monitor, frame or gap changes must prevent a comparison.");
    Assert(AudioChangeComparisons.Create(new[] { change with { PreviouslyObservedAt = null } }, new[] { before, after }).Single().Input is null &&
        AudioChangeComparisons.Create(new[] { change with { PreviouslyObservedAt = time.AddSeconds(-61) } }, new[] { before, after }).Single().Input is null,
        "Missing or widely separated console observations must be marked unavailable.");
    Assert(AudioChangeComparisons.Create(new[] { change }, new[] { before with { ObservedAt = time.AddSeconds(-5) }, after }).Single().Input is null,
        "A sample inside the uncertain change interval is not a valid before sample.");
}

static void MappingPersistence()
{
    var directory = Path.Combine(Path.GetTempPath(), $"wing-mapping-{Guid.NewGuid():N}");
    var path = Path.Combine(directory, "mappings.json");
    try
    {
        var mappings = new AudioMappings(path);
        mappings.Set(new AudioMappingConfiguration("Driver A", new[]
        {
            new AudioMapping(1, "FOH Left", 14, "Post fader", "Lead Vocal")
        }));
        var restored = new AudioMappings(path).Get();
        Assert(restored.DeviceName == "Driver A" && restored.Mappings.Single().ConsoleChannel == 14 &&
            restored.Mappings.Single().TapPoint == "Post fader" &&
            restored.Mappings.Single().InstrumentRole == "Lead Vocal", "Saved declarations must survive restart.");
        AssertThrows<ArgumentException>(() => mappings.Set(new AudioMappingConfiguration("Driver A", new[]
        {
            new AudioMapping(1, "Channel", 14, "Unknown", "Not an instrument role")
        })));
        AssertThrows<ArgumentException>(() => mappings.Set(new AudioMappingConfiguration("Driver A", new[]
        {
            new AudioMapping(0, "FOH Left", 14, "Unknown")
        })));
        Assert(new AudioMappings(path).Get().Mappings.Single().Input == 1,
            "Invalid declarations must not replace saved mappings.");
    }
    finally
    {
        if (File.Exists(path)) File.Delete(path);
        if (File.Exists(path + ".tmp")) File.Delete(path + ".tmp");
        if (Directory.Exists(directory)) Directory.Delete(directory);
    }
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
        var now = DateTimeOffset.UtcNow;
        var processing = new ReadOnlyChannelProcessing(1, new("AES50A", now), new(4, now), new(true, now),
            new("STD", now), new(false, now), new("COMP", now), "WING", "UNVERIFIED");
        store.SaveProcessing("192.168.1.1", processing);
        store.SaveProcessing("192.168.1.1", processing with { EqModel = new("E88", now.AddSeconds(1)),
            LowCutEnabled = new(false, now.AddSeconds(1)), LowCutFrequencyHz = new(80, now.AddSeconds(1)) });
        store.SaveProcessing("192.168.1.1", processing with { EqModel = new("E88", now.AddSeconds(2)),
            LowCutEnabled = new(true, now.AddSeconds(2)), LowCutFrequencyHz = new(100, now.AddSeconds(2)) });
        var restored = new ConsoleStateStore(path);
        Assert(restored.Observations().Single().Snapshot.Name == "B", "Latest observation must survive restart.");
        Assert(restored.Changes().Any(change => change.Field == "effective name" && change.Before == "A") &&
            restored.Changes().Any(change => change.Field == "EQ model" && change.Before == "STD" && change.After == "E88") &&
            restored.Changes().Any(change => change.Field == "low cut enabled" && change.Before == "False" && change.After == "True") &&
            restored.Changes().Any(change => change.Field == "low cut frequency (Hz)" && change.Before == "80" && change.After == "100") &&
            restored.Processing().Single().Snapshot.EqModel.Value == "E88",
            "Processing observations and attributed changes must survive restart.");
        File.WriteAllText(path, "{\"Observations\":[],\"Changes\":[]}");
        Assert(new ConsoleStateStore(path).Processing().Count == 0,
            "History from before processing monitoring must still load.");
    }
    finally
    {
        if (File.Exists(path)) File.Delete(path);
        var temporary = path + ".tmp";
        if (File.Exists(temporary)) File.Delete(temporary);
        if (Directory.Exists(directory)) Directory.Delete(directory);
    }
}

static void AudioHistoryPersistence()
{
    var directory = Path.Combine(Path.GetTempPath(), $"wing-audio-history-{Guid.NewGuid():N}");
    var path = Path.Combine(directory, "history.json");
    try
    {
        var now = DateTimeOffset.UtcNow;
        var silence = DSPAnalysisEngine.Analyze(new float[] { 0, 0 });
        var state = new AudioCaptureState(true, "Private driver", 48000, 1, 2, 0, null,
            now, new[] { silence }, Array.Empty<AudioAdvice>(), null, null);
        var store = new AudioHistoryStore(path);
        Assert(!store.Record(state with { Active = false }, now) &&
            !store.Record(state with { LastError = "failed" }, now) &&
            !store.Record(state with { UpdatedAt = now - TimeSpan.FromSeconds(3) }, now),
            "Stopped, failed and stale capture must not enter history.");
        Assert(store.Record(state, now) && !store.Record(state, now), "Fresh buffers must be stored once.");
        var restored = new AudioHistoryStore(path);
        var saved = restored.Recent(1).Single();
        Assert(saved.ObservedAt == now && saved.Inputs.Single().PeakDbfs is null && saved.Inputs.Single().IsSilent,
            "History must persist timestamps and represent silence without invalid numbers.");
        var json = File.ReadAllText(path);
        Assert(!json.Contains("Private driver", StringComparison.Ordinal) &&
            !json.Contains("\"samples\"", StringComparison.OrdinalIgnoreCase) &&
            !json.Contains("SIMULATED", StringComparison.Ordinal),
            "History must not contain device names, raw samples or demonstration data.");
        var revision = Guid.NewGuid();
        var captureId = Guid.NewGuid();
        var mapping = new AudioMappingConfiguration("Private driver",
            new[] { new AudioMapping(1, "Channel", 14, "UNKNOWN", "Lead Vocal") }, revision, now.AddSeconds(1));
        var attributable = new AudioHistoryStore();
        Assert(attributable.Record(state with { CaptureId = captureId }, now, mapping, "192.168.1.1", now.AddMinutes(-1)) &&
            attributable.Recent(1).Single().MappingRevision is null,
            "A mapping created after a buffer must not be attributed to it.");
        var later = now.AddSeconds(2);
        Assert(attributable.Record(state with { UpdatedAt = later, CaptureId = captureId }, later, mapping,
            "192.168.1.1", now.AddMinutes(-1)), "Fresh declared mappings should be retained with a sample.");
        var mapped = attributable.Recent(1).Single();
        Assert(mapped.MappingRevision == revision && mapped.CaptureId == captureId &&
            mapped.Inputs.Single().ConsoleChannel == 14 && mapped.ConsoleIp == "192.168.1.1",
            "Attribution must retain capture, mapping, and console identity.");
        var bounded = new AudioHistoryStore();
        for (var i = 0; i <= AudioHistoryStore.MaximumEntries; i++)
        {
            var time = now.AddSeconds(i);
            Assert(bounded.Record(state with { UpdatedAt = time }, time), "Fresh test entry should be recorded.");
        }
        Assert(bounded.Recent(AudioHistoryStore.MaximumEntries).Count == AudioHistoryStore.MaximumEntries &&
            bounded.Recent(AudioHistoryStore.MaximumEntries).Last().ObservedAt == now.AddSeconds(1),
            "History retention must discard its oldest entries.");
    }
    finally
    {
        if (File.Exists(path)) File.Delete(path);
        if (File.Exists(path + ".tmp")) File.Delete(path + ".tmp");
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

static void SnapshotImport()
{
    const string fixture = """
        {"type":"snapshot.8","creator_fw":"3.1.3","ae_globals":{"usbacfg":"4/4","clkrate":44100},
         "ae_data":{"io":{"out":{"USB":{"1":{"grp":"LCL","in":4},"2":{"grp":"OFF","in":0}}}},
         "ch":{"1":{"name":"Synthetic","mute":false,"fdr":0,"flt":{"lc":null},
         "eq":{"on":true,"mdl":"STD","1g":0,"1f":200,"1q":null},"dyn":{"on":false,"mdl":"COMP","thr":-18},
         "main":{"1":{"on":true},"3":{"on":true}}}},"main":{"3":{"name":"Synthetic stream"}}}}
        """;
    var store = new SnapshotStore();
    var result = store.Import(Encoding.UTF8.GetBytes(fixture));
    Assert(result.Channels.Count == 1 && result.UsbOutputs.Count == 2 && result.AssignedUsbOutputs == 1 &&
        result.SharedMain1And3 == 1 && result.SharedMainEvaluated == 1 &&
        result.MainOutputs.Single().Name == "Synthetic stream", "Saved USB, main name and send counts must be accurate.");
    Assert(result.Channels[0].Fields["fdr"].GetInt32() == 0 &&
        result.Channels[0].Fields["flt.lc"].ValueKind == JsonValueKind.Null &&
        result.Channels[0].Fields["eq.1g"].GetInt32() == 0 &&
        result.Channels[0].Fields["eq.1q"].ValueKind == JsonValueKind.Null &&
        result.Channels[0].Fields["dyn.thr"].GetInt32() == -18 &&
        !result.Channels[0].Fields.ContainsKey("flt.lcf"), "Zero, null and absent must remain distinct.");
    var now = DateTimeOffset.UtcNow;
    var states = new ConsoleStateStore();
    states.Save("192.168.1.1", new ReadOnlyChannelSnapshot(1, "Synthetic", -3, true, now,
        "synthetic", "unverified", now, now, now));
    states.SaveProcessing("192.168.1.1", new ReadOnlyChannelProcessing(1, new("TEST", now), new(1, now),
        new(true, now), new("STD", now), new(false, now), new("COMP", now), "synthetic", "unverified"));
    var active = new ConsoleMonitorStatus(true, "192.168.1.1", new[] { 1 }, now, null, now.AddSeconds(-1));
    var compared = store.Compare(states, active, now);
    Assert(compared.Single(item => item.Field == "name").Status == "SAVED CONTROL UNAVAILABLE OR STALE" &&
        compared.Single(item => item.Field == "mute").Status == "SAVED CONTROL UNAVAILABLE OR STALE" &&
        compared.Single(item => item.Field == "fdr").Status == "SAVED FADER COMPARISON UNSUPPORTED" &&
        compared.Single(item => item.Field == "eq.on").Status == "MATCH" &&
        compared.Single(item => item.Field == "flt.lc").Status == "SNAPSHOT UNKNOWN",
        "Effective values are not compared to saved controls; known equivalent fields can be compared.");
    states.SaveDump("192.168.1.1", new ReadOnlyChannelDump(1, WingNodeDump.Parse("name=Synthetic,mute=1,"),
        now, "synthetic node read", "unverified"));
    var controls = store.Compare(states, active, now);
    Assert(controls.Single(item => item.Field == "name").Status == "MATCH" &&
        controls.Single(item => item.Field == "mute").Status == "DIFFERENT",
        "Fresh saved controls may be compared without using effective readings.");
    Assert(store.Compare(states, active with { Active = false }, now).Single(item => item.Field == "eq.on").Status == "LIVE UNAVAILABLE OR STALE" &&
        store.Compare(states, active, now.AddSeconds(31)).Single(item => item.Field == "eq.on").Status == "LIVE UNAVAILABLE OR STALE" &&
        store.Compare(states, active, now.AddSeconds(31)).Single(item => item.Field == "name").Status == "SAVED CONTROL UNAVAILABLE OR STALE",
        "Stopped or stale readings cannot be compared.");
    var plugin = SnapshotStore.Parse(Encoding.UTF8.GetBytes("""
        {"type":"snapshot.8","ae_data":{"ch":{"2":{"eq":{"mdl":"SOUL","lmf3":true},
        "dyn":{"mdl":"WAVE","sust":12}}}}}
        """));
    Assert(plugin.Channels[0].Fields["eq.lmf3"].GetBoolean() &&
        plugin.Channels[0].Fields["dyn.sust"].GetInt32() == 12 &&
        !plugin.Channels[0].Fields.ContainsKey("dyn.thr"),
        "Model-specific raw fields must be retained without inventing fields from another model.");
    var pairFixture = SnapshotStore.Parse(Encoding.UTF8.GetBytes("""
        {"type":"snapshot.8","ae_data":{"main":{"1":{},"3":{}},"bus":{"1":{}},"ch":{
        "1":{"main":{"1":{"on":true},"3":{"on":true}},"send":{"1":{"on":false}}},
        "2":{"main":{"1":{"on":true},"3":{"on":null}},"send":{"1":{"on":true}}},
        "3":{"main":{"1":{"on":false},"3":{"on":true}},"send":{"1":{"on":1}}}}}}
        """));
    var pair = SnapshotOutputPairs.Compare(pairFixture, "main.1", "main.3")!;
    Assert(pair.Evaluated == 2 && pair.BothEnabled == 1 && pair.Channels[1].Stream is null,
        "Selected output pair must exclude null or missing flags.");
    var busPair = SnapshotOutputPairs.Compare(pairFixture, "main.1", "bus.1")!;
    Assert(busPair.Evaluated == 2 && busPair.BothEnabled == 1 && busPair.Channels[2].Stream is null,
        "Changing the selected output must recompute shared flags.");
    Assert(SnapshotOutputPairs.Compare(pairFixture, "main.1", "main.1")!.Notice.Contains("not independent feeds"),
        "Identical output selections must not be presented as independent.");
    AssertThrows<ArgumentException>(() => SnapshotOutputPairs.Compare(pairFixture, "main.1", "bus.99"));
    AssertThrows<ArgumentException>(() => store.Import(Encoding.UTF8.GetBytes("{\"type\":\"snapshot.8\",\"type\":\"snapshot.8\"}")));
    AssertThrows<ArgumentException>(() => store.Import(Encoding.UTF8.GetBytes("{\"type\":\"unknown\"}")));
    AssertThrows<ArgumentException>(() => store.Import(Encoding.UTF8.GetBytes("""
        {"type":"snapshot.8","ae_data":{"ch":{"1":{},"01":{}}}}
        """)));
    AssertThrows<ArgumentException>(() => store.Import(Encoding.UTF8.GetBytes("""
        {"type":"snapshot.8","ae_data":{"ch":{},"io":{"out":{"USB":{"1":{},"01":{}}}}}}
        """)));
    AssertThrows<ArgumentException>(() => store.Import(Encoding.UTF8.GetBytes("""
        {"type":"snapshot.8","ae_data":{"ch":{},"main":{"1":{},"01":{}}}}
        """)));
    AssertThrows<JsonException>(() => store.Import(Encoding.UTF8.GetBytes("{")));
    AssertThrows<ArgumentException>(() => store.Import(new byte[SnapshotStore.MaximumBytes + 1]));
    Assert(ReferenceEquals(store.Current, result), "Invalid import must not replace the previous snapshot.");
    store.Remove();
    Assert(store.Current is null, "Removing a snapshot must clear its memory state.");
}

static void CopilotOfflineConfiguration()
{
    var path = Path.Combine(Path.GetTempPath(), "wing-advisor-offline-sdk-check");
    var client = CopilotAdvisorService.CreateClient(path);
    client.DisposeAsync().AsTask().GetAwaiter().GetResult();
}

static void CopilotAvailability()
{
    const string key = "WING_ADVISOR_ENABLE_COPILOT_CHAT";
    var previous = Environment.GetEnvironmentVariable(key);
    try
    {
        Environment.SetEnvironmentVariable(key, null);
        Assert(CopilotAdvisorService.IsEnabled, "Copilot Chat must be available when no setting is provided.");
        Environment.SetEnvironmentVariable(key, "TrUe");
        Assert(CopilotAdvisorService.IsEnabled, "Explicit true must enable Copilot Chat.");
        Environment.SetEnvironmentVariable(key, "FaLsE");
        Assert(!CopilotAdvisorService.IsEnabled, "Explicit false must disable Copilot Chat.");
        Environment.SetEnvironmentVariable(key, "invalid");
        Assert(!CopilotAdvisorService.IsEnabled, "Malformed configuration must not enable Copilot Chat.");
    }
    finally
    {
        Environment.SetEnvironmentVariable(key, previous);
    }
}

static void CopilotContextBoundary()
{
    var store = new ConsoleStateStore();
    var now = DateTimeOffset.UtcNow;
    var old = now.AddMinutes(-1);
    store.Save("192.168.1.62", new ReadOnlyChannelSnapshot(
        14,
        "Lead Vocal",
        -3,
        false,
        old,
        "WING OSC read query",
        "VERIFIED", old, old, old));

    using var context = JsonDocument.Parse(store.CreatePromptContext("192.168.1.62", now.AddMinutes(-2), new[] { 14 }));
    var root = context.RootElement;
    var channels = root.GetProperty("channels");
    Assert(channels.GetArrayLength() == 1, "Only explicitly queried channel state should be included.");
    Assert(channels[0].GetProperty("freshness").GetString() == "STALE", "Old state must be labeled stale.");
    Assert(root.GetProperty("source").GetString()!.Contains("not audio measurement", StringComparison.Ordinal),
        "Console settings must not be presented as audio measurements.");
    Assert(!root.ToString().Contains("SIMULATED", StringComparison.Ordinal) &&
        !root.ToString().Contains("192.168.1.62", StringComparison.Ordinal),
        "Demonstration data and console addresses must not enter the Copilot context.");
    for (var channel = 1; channel <= 40; channel++)
    {
        store.Save("192.168.1.63", new ReadOnlyChannelSnapshot(
            channel, "Channel", -10, false, now, "WING", "UNVERIFIED", now, now, now));
    }
    using var bounded = JsonDocument.Parse(store.CreatePromptContext("192.168.1.63", now.AddSeconds(-1), Enumerable.Range(1, 40).ToArray()));
    Assert(bounded.RootElement.GetProperty("channels").GetArrayLength() == 40, "Chat context must be bounded.");
    Assert(!bounded.RootElement.ToString().Contains("Lead Vocal", StringComparison.Ordinal) &&
        !bounded.RootElement.ToString().Contains("192.168.1.63", StringComparison.Ordinal),
        "A previous console and device addresses must be excluded.");
    using var inactive = JsonDocument.Parse(store.CreatePromptContext(null, null, null));
    Assert(inactive.RootElement.GetProperty("channels").GetArrayLength() == 0 &&
        inactive.RootElement.GetProperty("processing").GetArrayLength() == 0,
        "Stopped or failed monitoring must not share cached console readings.");
    using var newerSession = JsonDocument.Parse(store.CreatePromptContext("192.168.1.63", now.AddSeconds(1), Enumerable.Range(1, 40).ToArray()));
    Assert(newerSession.RootElement.GetProperty("channels").GetArrayLength() == 0,
        "Previous-session readings must not be sent as current context.");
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
    public int DumpQueries { get; private set; }
    public bool InvalidDump { get; init; }
    public bool CompleteDump { get; init; }
    public bool FailOnce { get; init; }
    public bool InvalidSwitch { get; init; }
    public bool InvalidIndex { get; init; }
    public bool InvalidIntegerResponse { get; init; }
    public bool InvalidFrequency { get; init; }
    public int EffectiveMute { get; init; }
    public float EffectiveFader { get; init; } = -3f;
    public bool FailProcessing { get; init; }
    public TimeSpan RetryDelay { get; private set; }
    private DateTimeOffset? _failureAt;
    public SyntheticWingClient() : base(TimeSpan.FromSeconds(1)) { }
    public override Task<WingIdentity> DiscoverAsync(IPAddress address, CancellationToken cancellationToken)
    {
        Discoveries++;
        if (_failureAt.HasValue && RetryDelay == TimeSpan.Zero) RetryDelay = DateTimeOffset.UtcNow - _failureAt.Value;
        return Task.FromResult(new WingIdentity(address.ToString(), "Synthetic", "WING", "TEST", "3.1.3"));
    }
    protected override Task<OscMessage> QueryChannelDumpAsync(IPAddress address, int channel, CancellationToken cancellationToken)
    {
        DumpQueries++;
        var parsed = OscMessageCodec.Parse(OscMessageCodec.CreateChannelDumpQuery(channel));
        if (parsed.Arguments.Count != 1 || parsed.Arguments[0] is not "*")
            throw new InvalidDataException("Unsafe synthetic request.");
        return Task.FromResult(new OscMessage(InvalidDump ? "/ch/2" : $"/ch/{channel}",
            new object[] { CompleteDump
                ? "name=Synthetic,mute=0,fdr=-oo,in.conn.grp=A,in=4,..flt.lc=1,lcf=80,.eq.on=1,mdl=STD,.dyn.on=0,mdl=COMP,"
                : "name=Synthetic,mute=0,fdr=-oo,eq.on=1,mdl=STD," }));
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
        if (FailProcessing && path.EndsWith("/conn/grp", StringComparison.Ordinal))
            throw new System.Net.Sockets.SocketException((int)System.Net.Sockets.SocketError.TimedOut);
        object value = path.EndsWith("$name", StringComparison.Ordinal) ? "Synthetic" :
            path.EndsWith("$mute", StringComparison.Ordinal) ? EffectiveMute :
            path.EndsWith("/grp", StringComparison.Ordinal) ? "A" :
            path.EndsWith("/conn/in", StringComparison.Ordinal) ? (InvalidIndex ? 65 : 4) :
            path.EndsWith("/eq/on", StringComparison.Ordinal) ? (InvalidSwitch ? 2 : 1) :
            path.EndsWith("/dyn/on", StringComparison.Ordinal) ? 0 :
            path.EndsWith("/flt/lc", StringComparison.Ordinal) ? 1 :
            path.EndsWith("/flt/lcf", StringComparison.Ordinal) ? (InvalidFrequency ? 3000f : 80f) :
            path.EndsWith("/eq/mdl", StringComparison.Ordinal) ? "STD" :
            path.EndsWith("/dyn/mdl", StringComparison.Ordinal) ? "COMP" : EffectiveFader;
        return Task.FromResult(new OscMessage(path, path.EndsWith("/flt/lcf", StringComparison.Ordinal)
            ? new object[] { value.ToString()!, 0.5f, value }
            : value is int && !path.EndsWith("$mute", StringComparison.Ordinal)
            ? InvalidIntegerResponse ? new object[] { 0.5f } : new object[] { value.ToString()!, 0.5f, value }
            : new[] { value }));
    }
}
