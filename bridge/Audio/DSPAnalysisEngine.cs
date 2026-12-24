using System.Numerics;

namespace WingAudioEngineerBridge.Audio;

public sealed record AudioMeasurement(
    double PeakLinear,
    double RmsLinear,
    double PeakDbfs,
    double RmsDbfs,
    double CrestFactorDb,
    int NearFullScaleSamples,
    bool IsSilent);

public sealed record SpectrumBin(double FrequencyHz, double LevelDbfs);
public sealed record SpectrumSummary(double? LowFrequencyFraction, double RmsDbfs,
    double? DominantFrequencyHz = null, double? DominantFraction = null, double BinWidthHz = 0);

public static class DSPAnalysisEngine
{
    private const double SilenceThresholdDbfs = -90;
    private const float NearFullScaleThreshold = 0.999f;

    public static StereoMeasurement AnalyzeStereo(ReadOnlySpan<float> left, ReadOnlySpan<float> right)
    {
        if (left.IsEmpty || left.Length != right.Length)
            throw new ArgumentException("Stereo channels must contain equal, nonempty windows.");
        double leftPower = 0, rightPower = 0, cross = 0, midPower = 0, sidePower = 0, leftPeak = 0, rightPeak = 0;
        for (var i = 0; i < left.Length; i++)
        {
            if (!float.IsFinite(left[i]) || !float.IsFinite(right[i]))
                throw new ArgumentException("Samples must be finite values.");
            leftPower += (double)left[i] * left[i];
            rightPower += (double)right[i] * right[i];
            cross += (double)left[i] * right[i];
            var mid = ((double)left[i] + right[i]) / 2;
            var side = ((double)left[i] - right[i]) / 2;
            midPower += mid * mid;
            sidePower += side * side;
            leftPeak = Math.Max(leftPeak, Math.Abs((double)left[i]));
            rightPeak = Math.Max(rightPeak, Math.Abs((double)right[i]));
        }
        var denominator = Math.Sqrt(leftPower * rightPower);
        return new StereoMeasurement(
            denominator == 0 ? null : Math.Clamp(cross / denominator, -1, 1),
            Math.Sqrt(leftPower / left.Length),
            Math.Sqrt(rightPower / left.Length), leftPeak, rightPeak,
            Math.Sqrt(midPower / left.Length), Math.Sqrt(sidePower / left.Length));
    }

    public static AudioMeasurement Analyze(ReadOnlySpan<float> samples)
    {
        if (samples.IsEmpty)
        {
            throw new ArgumentException("At least one sample is required.", nameof(samples));
        }

        double peak = 0;
        double sumSquares = 0;
        var nearFullScale = 0;
        foreach (var sample in samples)
        {
            if (!float.IsFinite(sample))
            {
                throw new ArgumentException("Samples must be finite values.", nameof(samples));
            }

            var magnitude = Math.Abs(sample);
            peak = Math.Max(peak, magnitude);
            sumSquares += (double)sample * sample;
            if (magnitude >= NearFullScaleThreshold)
            {
                nearFullScale++;
            }
        }

        var rms = Math.Sqrt(sumSquares / samples.Length);
        var peakDbfs = ToDbfs(peak);
        var rmsDbfs = ToDbfs(rms);

        return new AudioMeasurement(
            peak,
            rms,
            peakDbfs,
            rmsDbfs,
            peak == 0 || rms == 0 ? 0 : peakDbfs - rmsDbfs,
            nearFullScale,
            rmsDbfs <= SilenceThresholdDbfs);
    }

    public static IReadOnlyList<AudioMeasurement> AnalyzeInterleaved(
        ReadOnlySpan<float> samples,
        int channelCount)
    {
        if (channelCount is < 1 or > 48)
        {
            throw new ArgumentOutOfRangeException(nameof(channelCount));
        }

        if (samples.IsEmpty || samples.Length % channelCount != 0)
        {
            throw new ArgumentException("Interleaved samples must contain complete frames.", nameof(samples));
        }

        var peaks = new double[channelCount];
        var sumSquares = new double[channelCount];
        var nearFullScale = new int[channelCount];
        for (var index = 0; index < samples.Length; index++)
        {
            var sample = samples[index];
            if (!float.IsFinite(sample))
            {
                throw new ArgumentException("Samples must be finite values.", nameof(samples));
            }

            var channel = index % channelCount;
            var magnitude = Math.Abs(sample);
            peaks[channel] = Math.Max(peaks[channel], magnitude);
            sumSquares[channel] += (double)sample * sample;
            if (magnitude >= NearFullScaleThreshold)
            {
                nearFullScale[channel]++;
            }
        }

        var frames = samples.Length / channelCount;
        var results = new AudioMeasurement[channelCount];
        for (var channel = 0; channel < channelCount; channel++)
        {
            var rms = Math.Sqrt(sumSquares[channel] / frames);
            var peakDbfs = ToDbfs(peaks[channel]);
            var rmsDbfs = ToDbfs(rms);
            results[channel] = new AudioMeasurement(
                peaks[channel],
                rms,
                peakDbfs,
                rmsDbfs,
                peaks[channel] == 0 || rms == 0 ? 0 : peakDbfs - rmsDbfs,
                nearFullScale[channel],
                rmsDbfs <= SilenceThresholdDbfs);
        }

        return results;
    }

    public static IReadOnlyList<SpectrumBin> AnalyzeSpectrum(
        ReadOnlySpan<float> samples,
        int sampleRate,
        int fftSize)
    {
        if (sampleRate <= 0)
        {
            throw new ArgumentOutOfRangeException(nameof(sampleRate));
        }

        if (fftSize is not (1024 or 2048 or 4096 or 8192))
        {
            throw new ArgumentOutOfRangeException(nameof(fftSize), "FFT size must be 1024, 2048, 4096, or 8192.");
        }

        if (samples.Length < fftSize)
        {
            throw new ArgumentException("The sample window must contain at least fftSize samples.", nameof(samples));
        }

        var frame = samples[^fftSize..];
        var spectrum = new Complex[fftSize];
        double windowSum = 0;
        for (var index = 0; index < fftSize; index++)
        {
            var sample = frame[index];
            if (!float.IsFinite(sample))
            {
                throw new ArgumentException("Samples must be finite values.", nameof(samples));
            }

            var window = 0.5 * (1 - Math.Cos(2 * Math.PI * index / (fftSize - 1)));
            spectrum[index] = new Complex(sample * window, 0);
            windowSum += window;
        }

        TransformForward(spectrum);
        var bins = new SpectrumBin[fftSize / 2 + 1];
        for (var index = 0; index < bins.Length; index++)
        {
            var scale = index is 0 || index == fftSize / 2 ? 1 : 2;
            var magnitude = spectrum[index].Magnitude * scale / windowSum;
            bins[index] = new SpectrumBin(index * (double)sampleRate / fftSize, ToDbfs(magnitude));
        }

        return bins;
    }

    public static SpectrumSummary AnalyzeSpectralBalance(ReadOnlySpan<float> samples, int sampleRate)
    {
        const int size = AudioWindow.WindowSize;
        if (sampleRate <= 0 || samples.Length != size)
            throw new ArgumentException("Spectral balance requires one complete 4096-frame window and a valid sample rate.");
        var spectrum = new Complex[size];
        double sumSquares = 0;
        for (var index = 0; index < size; index++)
        {
            var sample = samples[index];
            if (!float.IsFinite(sample)) throw new ArgumentException("Samples must be finite values.", nameof(samples));
            sumSquares += (double)sample * sample;
            var window = 0.5 * (1 - Math.Cos(2 * Math.PI * index / (size - 1)));
            spectrum[index] = new Complex(sample * window, 0);
        }
        TransformForward(spectrum);
        double lowPower = 0, totalPower = 0, dominantPower = 0;
        int dominantBin = 0;
        for (var index = 1; index <= size / 2; index++)
        {
            var frequency = index * (double)sampleRate / size;
            if (frequency < 20 || frequency > 20000) continue;
            var weight = index == size / 2 ? 1 : 2;
            var power = weight * (spectrum[index].Real * spectrum[index].Real + spectrum[index].Imaginary * spectrum[index].Imaginary);
            totalPower += power;
            if (frequency < 120) lowPower += power;
            if (power > dominantPower)
            {
                dominantPower = power;
                dominantBin = index;
            }
        }
        return new SpectrumSummary(totalPower > 0 ? lowPower / totalPower : null, ToDbfs(Math.Sqrt(sumSquares / size)),
            totalPower > 0 ? dominantBin * (double)sampleRate / size : null,
            totalPower > 0 ? dominantPower / totalPower : null, (double)sampleRate / size);
    }

    private static double ToDbfs(double magnitude) =>
        magnitude <= 0 ? double.NegativeInfinity : 20 * Math.Log10(magnitude);

    private static void TransformForward(Span<Complex> values)
    {
        var length = values.Length;
        for (int index = 1, reversed = 0; index < length; index++)
        {
            var bit = length >> 1;
            for (; (reversed & bit) != 0; bit >>= 1)
            {
                reversed ^= bit;
            }

            reversed ^= bit;
            if (index < reversed)
            {
                (values[index], values[reversed]) = (values[reversed], values[index]);
            }
        }

        for (var blockLength = 2; blockLength <= length; blockLength <<= 1)
        {
            var angle = -2 * Math.PI / blockLength;
            var step = new Complex(Math.Cos(angle), Math.Sin(angle));
            for (var blockStart = 0; blockStart < length; blockStart += blockLength)
            {
                var factor = Complex.One;
                var half = blockLength / 2;
                for (var offset = 0; offset < half; offset++)
                {
                    var even = values[blockStart + offset];
                    var odd = factor * values[blockStart + offset + half];
                    values[blockStart + offset] = even + odd;
                    values[blockStart + offset + half] = even - odd;
                    factor *= step;
                }
            }
        }
    }
}
