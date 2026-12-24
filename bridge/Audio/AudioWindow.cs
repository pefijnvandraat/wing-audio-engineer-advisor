namespace WingAudioEngineerBridge.Audio;

public sealed record StereoMeasurement(double? Correlation, double LeftRms, double RightRms,
    double LeftPeak, double RightPeak, double MidRms, double SideRms);
public sealed record SpectrumSnapshot(int Input, int SampleRate, DateTimeOffset CapturedAt, IReadOnlyList<SpectrumBin> Bins);
public sealed record StereoSnapshot(int LeftInput, int RightInput, int SampleRate, DateTimeOffset CapturedAt, StereoMeasurement Measurement);
public sealed record SpectralBalanceSnapshot(DateTimeOffset CapturedAt, IReadOnlyList<SpectrumSummary> Summaries);

public sealed class AudioWindow
{
    public const int WindowSize = 4096;
    private readonly object _gate = new();
    private readonly float[][] _channels;
    private readonly int _sampleRate;
    private int _position;
    private int _count;
    private DateTimeOffset _capturedAt;

    public AudioWindow(int channelCount, int sampleRate)
    {
        if (channelCount is < 1 or > 48 || sampleRate <= 0)
            throw new ArgumentOutOfRangeException(nameof(channelCount));
        _channels = Enumerable.Range(0, channelCount).Select(_ => new float[WindowSize]).ToArray();
        _sampleRate = sampleRate;
    }

    public void Append(ReadOnlySpan<float> samples, DateTimeOffset capturedAt)
    {
        if (samples.IsEmpty || samples.Length % _channels.Length != 0)
            throw new ArgumentException("Audio must contain complete frames.", nameof(samples));
        foreach (var sample in samples)
            if (!float.IsFinite(sample))
                throw new ArgumentException("Samples must be finite values.", nameof(samples));

        lock (_gate)
        {
            for (var frame = 0; frame < samples.Length / _channels.Length; frame++)
            {
                for (var channel = 0; channel < _channels.Length; channel++)
                    _channels[channel][_position] = samples[frame * _channels.Length + channel];
                _position = (_position + 1) % WindowSize;
                _count = Math.Min(WindowSize, _count + 1);
            }
            _capturedAt = capturedAt;
        }
    }

    public SpectrumSnapshot Spectrum(int input)
    {
        var (channels, timestamp) = ReadChannels(input);
        return new SpectrumSnapshot(input, _sampleRate, timestamp,
            DSPAnalysisEngine.AnalyzeSpectrum(channels[0], _sampleRate, WindowSize));
    }

    public StereoSnapshot Stereo(int leftInput, int rightInput)
    {
        if (leftInput == rightInput)
            throw new ArgumentException("Left and right inputs must be distinct.");
        var (channels, timestamp) = ReadChannels(leftInput, rightInput);
        return new StereoSnapshot(leftInput, rightInput, _sampleRate, timestamp,
            DSPAnalysisEngine.AnalyzeStereo(channels[0], channels[1]));
    }

    public SpectralBalanceSnapshot SpectralBalance()
    {
        var (channels, timestamp) = ReadChannels(Enumerable.Range(1, _channels.Length).ToArray());
        return new SpectralBalanceSnapshot(timestamp,
            channels.Select(channel => DSPAnalysisEngine.AnalyzeSpectralBalance(channel, _sampleRate)).ToArray());
    }

    private (float[][] Channels, DateTimeOffset CapturedAt) ReadChannels(params int[] inputs)
    {
        if (inputs.Any(input => input < 1 || input > _channels.Length))
            throw new ArgumentOutOfRangeException(nameof(inputs), "Input is outside the capture channel count.");
        lock (_gate)
        {
            var age = DateTimeOffset.UtcNow - _capturedAt;
            if (_count < WindowSize || age < TimeSpan.Zero || age > TimeSpan.FromSeconds(2))
                throw new InvalidOperationException("A fresh, complete audio window is not available.");

            var result = new float[inputs.Length][];
            for (var channel = 0; channel < inputs.Length; channel++)
            {
                result[channel] = new float[WindowSize];
                var source = _channels[inputs[channel] - 1];
                Array.Copy(source, _position, result[channel], 0, WindowSize - _position);
                Array.Copy(source, 0, result[channel], WindowSize - _position, _position);
            }
            return (result, _capturedAt);
        }
    }
}
