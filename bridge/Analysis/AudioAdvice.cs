using WingAudioEngineerBridge.Audio;
using System.Globalization;

namespace WingAudioEngineerBridge.Analysis;

public sealed record AudioAdvice(int Input, string Severity, string Message, string Source, DateTimeOffset ObservedAt,
    string? Kind = null, int? RelatedInput = null, string? Evidence = null, string? Interpretation = null,
    string? SuggestedAction = null, string? Confidence = null, string? Verification = null);

public sealed class AudioAdviceAccumulator
{
    private readonly double[] _peaks;
    private readonly long[] _nearFullScale;
    private readonly double[] _sumSquares;
    private long _frames;
    private DateTimeOffset? _startedAt;

    public AudioAdviceAccumulator(int channels)
    {
        if (channels is < 1 or > 48) throw new ArgumentOutOfRangeException(nameof(channels));
        _peaks = new double[channels];
        _nearFullScale = new long[channels];
        _sumSquares = new double[channels];
    }

    public IReadOnlyList<AudioAdvice>? Add(IReadOnlyList<AudioMeasurement> measurements, DateTimeOffset timestamp, int frames,
        PeakThresholds? thresholds = null)
    {
        thresholds ??= new PeakThresholds();
        AdvisorSettings.ValidatePeakThresholds(thresholds);
        if (measurements.Count != _peaks.Length) throw new ArgumentException("Measurement channel count changed.");
        if (frames <= 0) throw new ArgumentOutOfRangeException(nameof(frames));
        _startedAt ??= timestamp;
        _frames += frames;
        for (var i = 0; i < _peaks.Length; i++)
        {
            _peaks[i] = Math.Max(_peaks[i], measurements[i].PeakLinear);
            _nearFullScale[i] += measurements[i].NearFullScaleSamples;
            _sumSquares[i] += measurements[i].RmsLinear * measurements[i].RmsLinear * frames;
        }
        if (timestamp - _startedAt < TimeSpan.FromSeconds(1)) return null;

        var result = new List<AudioAdvice>();
        for (var i = 0; i < _peaks.Length; i++)
        {
            var peak = _peaks[i] > 0 ? (20 * Math.Log10(_peaks[i])).ToString("F1", CultureInfo.InvariantCulture) : "−∞";
            if (_nearFullScale[i] > 0)
                result.Add(new AudioAdvice(i + 1, "HIGH", $"Peak {peak} dBFS; {_nearFullScale[i]} samples approached digital full scale. Check the input signal path and gain; this does not prove where clipping occurred.", "ASIO input samples", timestamp, "PEAK",
                    Evidence: $"Peak {peak} dBFS; {_nearFullScale[i]} samples near full scale.",
                    Interpretation: "The measured signal may lack headroom; these samples do not locate the source of clipping.",
                    SuggestedAction: "Inspect the input signal path and gain without automatic changes.", Confidence: "HIGH for measurement; cause unknown",
                    Verification: "Listen and check the source, tap point and relevant meters."));
            else if (_peaks[i] >= Math.Pow(10, thresholds.CriticalDbfs / 20))
                result.Add(new AudioAdvice(i + 1, "HIGH", $"Peak {peak} dBFS reached the configured critical threshold of {thresholds.CriticalDbfs.ToString("F1", CultureInfo.InvariantCulture)} dBFS. Check headroom and listen before making changes; this does not establish clipping.", "ASIO input samples", timestamp, "PEAK",
                    Evidence: $"Peak {peak} dBFS; configured critical threshold {thresholds.CriticalDbfs.ToString("F1", CultureInfo.InvariantCulture)} dBFS.",
                    Interpretation: "Headroom is low; clipping is not established.", SuggestedAction: "Check the signal path and available headroom.",
                    Confidence: "HIGH for threshold crossing; cause unknown", Verification: "Listen and check the source, tap point and relevant meters."));
            else if (_peaks[i] >= Math.Pow(10, thresholds.WarningDbfs / 20))
                result.Add(new AudioAdvice(i + 1, "WARNING", $"Peak {peak} dBFS reached the configured warning threshold of {thresholds.WarningDbfs.ToString("F1", CultureInfo.InvariantCulture)} dBFS. Check available headroom; this does not establish clipping.", "ASIO input samples", timestamp, "PEAK",
                    Evidence: $"Peak {peak} dBFS; configured warning threshold {thresholds.WarningDbfs.ToString("F1", CultureInfo.InvariantCulture)} dBFS.",
                    Interpretation: "Headroom may be limited; clipping is not established.", SuggestedAction: "Check the signal path and available headroom.",
                    Confidence: "HIGH for threshold crossing; cause unknown", Verification: "Listen and check the source, tap point and relevant meters."));
            else if (_peaks[i] > 0 && _sumSquares[i] > 0)
            {
                var rms = Math.Sqrt(_sumSquares[i] / _frames);
                var rmsDb = 20 * Math.Log10(rms);
                var crestDb = 20 * Math.Log10(_peaks[i] / rms);
                if (rmsDb > -50 && crestDb < 2)
                    result.Add(new AudioAdvice(i + 1, "INFO",
                        $"Measured crest factor {crestDb.ToString("F1", CultureInfo.InvariantCulture)} dB over the latest interval. Sustained or naturally dense sources can produce this; listen and check dynamics before making changes.",
                        "ASIO input samples, approximately one second", timestamp, "LOW_CREST",
                        Evidence: $"Measured crest factor {crestDb.ToString("F1", CultureInfo.InvariantCulture)} dB over the latest interval.",
                        Interpretation: "A dense or sustained source may be normal; compression cannot be inferred.",
                        SuggestedAction: "Listen and inspect the source and dynamics settings.", Confidence: "LOW for cause",
                        Verification: "Verify the tap point and actual gain reduction before changing processing."));
            }
        }
        Array.Clear(_peaks);
        Array.Clear(_nearFullScale);
        Array.Clear(_sumSquares);
        _frames = 0;
        _startedAt = timestamp;
        return result.OrderBy(item => item.Severity switch { "HIGH" => 0, "WARNING" => 1, _ => 2 }).ThenBy(item => item.Input).ToArray();
    }
}

public static class SpectralAdvice
{
    public static IReadOnlyList<AudioAdvice> Evaluate(IReadOnlyList<SpectrumSummary> summaries, DateTimeOffset timestamp)
    {
        var result = new List<AudioAdvice>();
        for (var i = 0; i < summaries.Count; i++)
        {
            var summary = summaries[i];
            if (summary.RmsDbfs > -60 && summary.LowFrequencyFraction is >= 0.7)
            {
                var percentage = (100 * summary.LowFrequencyFraction.Value).ToString("F0", CultureInfo.InvariantCulture);
                result.Add(new AudioAdvice(i + 1, "INFO",
                    $"{percentage}% of measured 20 Hz–20 kHz spectral energy is below 120 Hz in the latest short window. This can be normal for bass sources; check whether it suits this source before adjusting anything.",
                    "ASIO input FFT, 4096 frames", timestamp, "LOW_FREQUENCY",
                    Evidence: $"{percentage}% of measured 20 Hz–20 kHz energy is below 120 Hz in the short window.",
                    Interpretation: "Low-frequency emphasis can be normal for this source.",
                    SuggestedAction: "Listen and investigate only if the energy is unwanted.", Confidence: "LOW for an audible problem",
                    Verification: "Check the source, mapping, tap point and full mix before adjusting filtering."));
            }

        }
        return result;
    }
}

public sealed class SustainedToneTracker
{
    private readonly double?[] _frequency;
    private readonly int[] _consecutive;
    private readonly double?[] _lastLevel;
    private readonly double?[] _growthStart;
    private readonly int[] _growthWindows;
    private DateTimeOffset? _lastAt;

    public SustainedToneTracker(int channels)
    {
        if (channels is < 1 or > 48) throw new ArgumentOutOfRangeException(nameof(channels));
        _frequency = new double?[channels];
        _consecutive = new int[channels];
        _lastLevel = new double?[channels];
        _growthStart = new double?[channels];
        _growthWindows = new int[channels];
    }

    public IReadOnlyList<AudioAdvice> Evaluate(IReadOnlyList<SpectrumSummary> summaries, DateTimeOffset timestamp)
    {
        if (summaries.Count != _frequency.Length) throw new ArgumentException("Spectrum channel count changed.");
        var elapsed = _lastAt.HasValue ? timestamp - _lastAt.Value : TimeSpan.Zero;
        var consecutive = elapsed >= TimeSpan.FromMilliseconds(500) && elapsed <= TimeSpan.FromSeconds(2.5);
        var result = new List<AudioAdvice>();
        for (var i = 0; i < summaries.Count; i++)
        {
            var summary = summaries[i];
            var eligible = double.IsFinite(summary.RmsDbfs) && summary.RmsDbfs > -50 &&
                summary.DominantFraction is >= 0.35 and <= 1 &&
                summary.DominantFrequencyHz.HasValue && double.IsFinite(summary.DominantFrequencyHz.Value) &&
                double.IsFinite(summary.BinWidthHz) && summary.BinWidthHz > 0;
            if (!eligible)
            {
                _frequency[i] = null;
                _consecutive[i] = 0;
                _lastLevel[i] = null;
                _growthStart[i] = null;
                _growthWindows[i] = 0;
                continue;
            }
            var frequency = summary.DominantFrequencyHz!.Value;
            var stable = consecutive && _frequency[i].HasValue &&
                Math.Abs(frequency - _frequency[i]!.Value) <= summary.BinWidthHz * 1.5;
            _consecutive[i] = stable ? _consecutive[i] + 1 : 1;
            _frequency[i] = frequency;
            var level = summary.RmsDbfs + 10 * Math.Log10(summary.DominantFraction!.Value);
            if (stable && _lastLevel[i].HasValue && level >= _lastLevel[i]!.Value + 0.5)
                _growthWindows[i] = Math.Min(_growthWindows[i] + 1, 3600);
            else
            {
                _growthStart[i] = level;
                _growthWindows[i] = 0;
            }
            _lastLevel[i] = level;
            if (_growthWindows[i] >= 2 && _growthStart[i].HasValue && level - _growthStart[i]!.Value >= 4)
                result.Add(new AudioAdvice(i + 1, "WARNING",
                    $"A stable narrow-band component near {frequency.ToString("F0", CultureInfo.InvariantCulture)} Hz grew across consecutive windows. This may be a musical source, not feedback; monitor it and verify before adjusting.",
                    "ASIO input FFT, repeated short windows", timestamp, "POSSIBLE_FEEDBACK_GROWTH",
                    Evidence: $"Relative narrow-band level proxy rose approximately {(level - _growthStart[i]!.Value).ToString("F1", CultureInfo.InvariantCulture)} dB across {_growthWindows[i] + 1} windows.",
                    Interpretation: "A growing tone can also occur in normal audio; feedback is not confirmed.",
                    SuggestedAction: "Listen, check the mapped source and monitor path, and avoid increasing gain while investigating.",
                    Confidence: "LOW for feedback", Verification: "Verify the source and frequency before a controlled adjustment."));
            if (_consecutive[i] >= 3)
                result.Add(new AudioAdvice(i + 1, "INFO",
                    $"Narrow-band energy near {frequency.ToString("F0", CultureInfo.InvariantCulture)} Hz persisted across three analysis windows. This can be a normal sustained sound and does not establish feedback; listen and investigate if it persists.",
                    "ASIO input FFT, repeated short windows", timestamp, "SUSTAINED_TONE",
                    Evidence: $"Narrow-band energy near {frequency.ToString("F0", CultureInfo.InvariantCulture)} Hz persisted across three windows.",
                    Interpretation: "A sustained musical tone is also possible; this does not establish feedback.",
                    SuggestedAction: "Listen and investigate microphone and monitor interaction if concerning.", Confidence: "LOW for feedback",
                    Verification: "Confirm the source and suspected frequency before any controlled adjustment."));
        }
        _lastAt = timestamp;
        return result;
    }
}
