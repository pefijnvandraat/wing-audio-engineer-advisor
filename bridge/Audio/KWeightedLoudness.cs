using System.Buffers;
using WingAudioEngineerBridge.Analysis;

namespace WingAudioEngineerBridge.Audio;

public sealed record LoudnessSnapshot(
    int LeftInput, int RightInput, int SampleRate, DateTimeOffset CapturedAt,
    bool MomentaryReady, double? MomentaryLufs, bool ShortTermReady, double? ShortTermLufs,
    bool IntegratedReady, double? IntegratedLufs, double IntegratedSeconds, string IntegratedStatus,
    bool InterpolatedPeakReady, double? InterpolatedPeakDbfs,
    bool RangeReady, double? RangeLu);

public sealed class KWeightedLoudness
{
    private const int SampleRate = 48000;
    private const int ChunkFrames = SampleRate / 10;
    private const int ShortTermChunks = 30;
    private const int MomentaryChunks = 4;
    private readonly object _gate = new();
    private readonly FilterState[] _channels;
    private readonly double[][] _powers;
    private readonly double[] _pendingPowers;
    private int _framesInChunk;
    private int _position;
    private int _chunkCount;
    private DateTimeOffset _capturedAt;
    private StreamBlocks? _stream;

    public KWeightedLoudness(int channels, int sampleRate)
    {
        if (channels is < 1 or > 48) throw new ArgumentOutOfRangeException(nameof(channels));
        if (sampleRate != SampleRate)
            throw new NotSupportedException("K-weighted loudness is currently available only at 48000 Hz.");
        _channels = new FilterState[channels];
        _powers = Enumerable.Range(0, channels).Select(_ => new double[ShortTermChunks]).ToArray();
        _pendingPowers = new double[channels];
    }

    public void SetStreamInputs(int? left, int? right, AudioMappingConfiguration mapping)
    {
        if (left.HasValue != right.HasValue || left == right && left.HasValue ||
            left is < 1 || right is < 1 || left > _channels.Length || right > _channels.Length)
            throw new ArgumentException("Select two distinct inputs within the capture channel count, or clear both.");
        lock (_gate)
        {
            if (_stream?.Left == left && _stream?.Right == right &&
                (_stream is null || ReferenceEquals(_stream.Mapping, mapping))) return;
            _stream = left.HasValue ? new StreamBlocks(left.Value, right!.Value, mapping)
                { Chunks = _framesInChunk == 0 ? 0 : -1, RangeChunks = _framesInChunk == 0 ? 0 : -1 } : null;
        }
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
                _stream?.AddSamples(samples[frame * _channels.Length + _stream.Left - 1],
                    samples[frame * _channels.Length + _stream.Right - 1]);
                for (var channel = 0; channel < _channels.Length; channel++)
                {
                    var filtered = _channels[channel].Process(samples[frame * _channels.Length + channel]);
                    _pendingPowers[channel] += filtered * filtered;
                }
                if (++_framesInChunk != ChunkFrames) continue;
                for (var channel = 0; channel < _channels.Length; channel++)
                {
                    _powers[channel][_position] = _pendingPowers[channel] / ChunkFrames;
                    _pendingPowers[channel] = 0;
                }
                _position = (_position + 1) % ShortTermChunks;
                _chunkCount = Math.Min(ShortTermChunks, _chunkCount + 1);
                if (_stream is not null)
                {
                    _stream.Chunks = Math.Min(MomentaryChunks, _stream.Chunks + 1);
                    if (_stream.Chunks >= MomentaryChunks)
                        _stream.Add(Power(_stream.Left - 1, _stream.Right - 1, MomentaryChunks));
                    _stream.RangeChunks = Math.Min(ShortTermChunks, _stream.RangeChunks + 1);
                    if (_stream.RangeChunks >= ShortTermChunks)
                        _stream.AddRange(Power(_stream.Left - 1, _stream.Right - 1, ShortTermChunks));
                }
                _framesInChunk = 0;
                _capturedAt = capturedAt;
            }
        }
    }

    public LoudnessSnapshot Stereo(int leftInput, int rightInput, DateTimeOffset now, AudioMappingConfiguration? mapping = null)
    {
        if (leftInput == rightInput || leftInput < 1 || rightInput < 1 ||
            leftInput > _channels.Length || rightInput > _channels.Length)
            throw new ArgumentException("Select two distinct inputs within the capture channel count.");
        double[]? integratedBlocks = null;
        double[]? rangeBlocks = null;
        var integratedCount = 0;
        var rangeCount = 0;
        StreamBlocks? stream;
        LoudnessSnapshot snapshot;
        lock (_gate)
        {
            var age = now - _capturedAt;
            if (_chunkCount == 0 || age < TimeSpan.Zero || age > TimeSpan.FromSeconds(2))
                throw new InvalidOperationException("Fresh K-weighted audio is not available.");
            var momentaryReady = _chunkCount >= MomentaryChunks;
            var shortReady = _chunkCount >= ShortTermChunks;
            stream = _stream is { } mapped && mapped.Left == leftInput && mapped.Right == rightInput &&
                ReferenceEquals(mapped.Mapping, mapping) ? mapped : null;
            var integratedReady = stream is { Count: > 0, Overflow: false };
            if (integratedReady)
            {
                integratedCount = stream!.Count;
                integratedBlocks = ArrayPool<double>.Shared.Rent(integratedCount);
                Array.Copy(stream.Values, integratedBlocks, integratedCount);
            }
            var rangeReady = stream is { RangeCount: > 0, Overflow: false };
            if (rangeReady)
            {
                rangeCount = stream!.RangeCount;
                rangeBlocks = ArrayPool<double>.Shared.Rent(rangeCount);
                Array.Copy(stream.RangeValues, rangeBlocks, rangeCount);
            }
            snapshot = new LoudnessSnapshot(leftInput, rightInput, SampleRate, _capturedAt,
                momentaryReady, momentaryReady ? Level(leftInput - 1, rightInput - 1, MomentaryChunks) : null,
                shortReady, shortReady ? Level(leftInput - 1, rightInput - 1, ShortTermChunks) : null,
                integratedReady, null, stream is { Count: > 0 } ? (stream.Count + 3) / 10d : 0,
                stream is null ? "The pair is not the current mapped livestream." :
                stream.Overflow ? "Six-hour limit reached; restart capture to start a new measurement." :
                integratedReady ? "Since this uninterrupted livestream mapping began." : "Waiting for 400 ms of mapped audio.",
                stream?.PeakReady == true, stream?.PeakDbfs, rangeReady, null);
        }
        if (integratedBlocks is null) return snapshot;
        try
        {
            var integrated = Integrated(integratedBlocks.AsSpan(0, integratedCount));
            var range = rangeBlocks is null ? null : LoudnessRange(rangeBlocks.AsSpan(0, rangeCount));
            lock (_gate)
            {
                if (!ReferenceEquals(stream, _stream) || stream!.Overflow)
                    throw new InvalidOperationException("The livestream mapping or measurement limit changed while loudness was being read.");
            }
            return snapshot with { IntegratedLufs = integrated, RangeLu = range };
        }
        finally
        {
            ArrayPool<double>.Shared.Return(integratedBlocks);
            if (rangeBlocks is not null) ArrayPool<double>.Shared.Return(rangeBlocks);
        }
    }

    private double? Level(int left, int right, int count)
    {
        var mean = Power(left, right, count);
        return mean > 0 ? -0.691 + 10 * Math.Log10(mean) : null;
    }

    private double Power(int left, int right, int count)
    {
        double sum = 0;
        for (var i = 1; i <= count; i++)
        {
            var index = (_position - i + ShortTermChunks) % ShortTermChunks;
            sum += _powers[left][index] + _powers[right][index];
        }
        return sum / count;
    }

    private static double? Integrated(ReadOnlySpan<double> blocks)
    {
        var absolute = Math.Pow(10, (-70 + 0.691) / 10);
        double absoluteSum = 0;
        var absoluteCount = 0;
        foreach (var power in blocks)
            if (power > absolute) { absoluteSum += power; absoluteCount++; }
        if (absoluteCount == 0) return null;
        var threshold = Math.Max(absolute, absoluteSum / absoluteCount / 10);
        double sum = 0;
        var count = 0;
        foreach (var power in blocks)
            if (power > threshold) { sum += power; count++; }
        return count == 0 ? null : -0.691 + 10 * Math.Log10(sum / count);
    }

    private static double? LoudnessRange(Span<double> blocks)
    {
        var absolute = Math.Pow(10, (-70 + 0.691) / 10);
        double sum = 0;
        var count = 0;
        foreach (var power in blocks)
            if (power > absolute) { sum += power; count++; }
        if (count == 0) return null;
        var threshold = Math.Max(absolute, sum / count / 100);
        var kept = 0;
        foreach (var power in blocks)
            if (power > threshold) blocks[kept++] = -0.691 + 10 * Math.Log10(power);
        if (kept == 0) return null;
        var levels = blocks[..kept];
        levels.Sort();
        return Percentile(levels, 0.95) - Percentile(levels, 0.10);
    }

    private static double Percentile(ReadOnlySpan<double> sorted, double fraction)
    {
        var position = (sorted.Length - 1) * fraction;
        var lower = (int)position;
        var upper = Math.Min(lower + 1, sorted.Length - 1);
        return sorted[lower] + (sorted[upper] - sorted[lower]) * (position - lower);
    }

    private sealed class StreamBlocks(int left, int right, AudioMappingConfiguration mapping)
    {
        private const int MaximumBlocks = 216000;
        public int Left { get; } = left;
        public int Right { get; } = right;
        public AudioMappingConfiguration Mapping { get; } = mapping;
        public double[] Values { get; } = new double[MaximumBlocks];
        public double[] RangeValues { get; } = new double[MaximumBlocks];
        public int Count { get; private set; }
        public int RangeCount { get; private set; }
        public int Chunks { get; set; }
        public int RangeChunks { get; set; }
        public bool Overflow { get; private set; }
        private readonly InterpolatedPeak _leftPeak = new();
        private readonly InterpolatedPeak _rightPeak = new();
        private readonly double[] _peaks = new double[10];
        private double _pendingPeak;
        private int _peakFrames;
        private int _peakPosition;
        private int _peakChunks;
        public bool PeakReady => _peakChunks == _peaks.Length;
        public double? PeakDbfs
        {
            get
            {
                if (!PeakReady) return null;
                var peak = _peaks.Max();
                return peak > 0 ? 20 * Math.Log10(peak) : null;
            }
        }

        public void AddSamples(float left, float right)
        {
            var leftPeak = _leftPeak.Add(left);
            var rightPeak = _rightPeak.Add(right);
            if (!leftPeak.HasValue || !rightPeak.HasValue) return;
            _pendingPeak = Math.Max(_pendingPeak, Math.Max(leftPeak.Value, rightPeak.Value));
            if (++_peakFrames != ChunkFrames) return;
            _peaks[_peakPosition] = _pendingPeak;
            _peakPosition = (_peakPosition + 1) % _peaks.Length;
            _peakChunks = Math.Min(_peakChunks + 1, _peaks.Length);
            _peakFrames = 0;
            _pendingPeak = 0;
        }

        public void Add(double power)
        {
            if (Count == Values.Length) { Overflow = true; return; }
            Values[Count++] = power;
        }

        public void AddRange(double power)
        {
            if (RangeCount == RangeValues.Length) { Overflow = true; return; }
            RangeValues[RangeCount++] = power;
        }
    }

    private struct FilterState
    {
        private double _shelf1, _shelf2, _highPass1, _highPass2;

        public double Process(double input)
        {
            var shelf = 1.53512485958697 * input + _shelf1;
            _shelf1 = -2.69169618940638 * input + 1.69065929318241 * shelf + _shelf2;
            _shelf2 = 1.19839281085285 * input - 0.73248077421585 * shelf;
            var output = shelf + _highPass1;
            _highPass1 = -2 * shelf + 1.99004745483398 * output + _highPass2;
            _highPass2 = shelf - 0.99007225036621 * output;
            return output;
        }
    }
}
