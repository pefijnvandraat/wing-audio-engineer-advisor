using WingAudioEngineerBridge.Audio;
using System.Globalization;

namespace WingAudioEngineerBridge.Analysis;

public sealed record AudioAdvice(int Input, string Severity, string Message, string Source, DateTimeOffset ObservedAt);

public sealed class AudioAdviceAccumulator
{
    private readonly double[] _peaks;
    private readonly long[] _nearFullScale;
    private DateTimeOffset? _startedAt;

    public AudioAdviceAccumulator(int channels)
    {
        if (channels is < 1 or > 48) throw new ArgumentOutOfRangeException(nameof(channels));
        _peaks = new double[channels];
        _nearFullScale = new long[channels];
    }

    public IReadOnlyList<AudioAdvice>? Add(IReadOnlyList<AudioMeasurement> measurements, DateTimeOffset timestamp)
    {
        if (measurements.Count != _peaks.Length) throw new ArgumentException("Measurement channel count changed.");
        _startedAt ??= timestamp;
        for (var i = 0; i < _peaks.Length; i++)
        {
            _peaks[i] = Math.Max(_peaks[i], measurements[i].PeakLinear);
            _nearFullScale[i] += measurements[i].NearFullScaleSamples;
        }
        if (timestamp - _startedAt < TimeSpan.FromSeconds(1)) return null;

        var result = new List<AudioAdvice>();
        for (var i = 0; i < _peaks.Length; i++)
        {
            var peak = _peaks[i] > 0 ? (20 * Math.Log10(_peaks[i])).ToString("F1", CultureInfo.InvariantCulture) : "−∞";
            if (_nearFullScale[i] > 0)
                result.Add(new AudioAdvice(i + 1, "HIGH", $"Peak {peak} dBFS; {_nearFullScale[i]} samples approached digital full scale. Check the input signal path and gain; this does not prove where clipping occurred.", "ASIO input samples", timestamp));
            else if (_peaks[i] >= Math.Pow(10, -3d / 20))
                result.Add(new AudioAdvice(i + 1, "WARNING", $"Peak {peak} dBFS is within 3 dB of digital full scale. Check headroom and listen before making changes.", "ASIO input samples", timestamp));
        }
        Array.Clear(_peaks);
        Array.Clear(_nearFullScale);
        _startedAt = timestamp;
        return result.OrderBy(item => item.Severity == "HIGH" ? 0 : 1).ThenBy(item => item.Input).ToArray();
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
                    "ASIO input FFT, 4096 frames", timestamp));
            }
        }
        return result;
    }
}
