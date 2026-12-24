using System.Text.Json;
using WingAudioEngineerBridge.Audio;

namespace WingAudioEngineerBridge.Analysis;

public sealed record HistoricalInput(int Input, double? PeakDbfs, double? RmsDbfs,
    double? CrestFactorDb, int NearFullScaleSamples, bool IsSilent,
    int? ConsoleChannel = null, string? TapPoint = null, string? InstrumentRole = null);
public sealed record AudioHistoryEntry(DateTimeOffset ObservedAt, int SampleRate, int BufferFrames,
    long Overruns, IReadOnlyList<HistoricalInput> Inputs, Guid? CaptureId = null, Guid? MappingRevision = null,
    string? ConsoleIp = null, DateTimeOffset? MonitorStartedAt = null, long? ContinuityEpoch = null);

public sealed class AudioHistoryStore
{
    public const int MaximumEntries = 360;
    private readonly object _gate = new();
    private readonly string? _path;
    private IReadOnlyList<AudioHistoryEntry> _entries = Array.Empty<AudioHistoryEntry>();

    public AudioHistoryStore(string? path = null)
    {
        _path = path;
        if (path is null || !File.Exists(path)) return;
        var entries = JsonSerializer.Deserialize<AudioHistoryEntry[]>(File.ReadAllText(path))
            ?? throw new InvalidDataException("Audio history is empty or invalid.");
        _entries = entries.TakeLast(MaximumEntries).ToArray();
    }

    public bool Record(AudioCaptureState state, DateTimeOffset now, AudioMappingConfiguration? mapping = null,
        string? monitoredConsoleIp = null, DateTimeOffset? monitorStartedAt = null)
    {
        if (!state.IsFreshAt(now)) return false;
        var applicable = mapping is not null && mapping.Revision != Guid.Empty && mapping.UpdatedAt <= state.UpdatedAt &&
            mapping.UpdatedAt.HasValue &&
            string.Equals(mapping.DeviceName, state.DeviceName, StringComparison.Ordinal) ? mapping : null;
        var entry = new AudioHistoryEntry(state.UpdatedAt, state.SampleRate, state.BufferFrames, state.Overruns,
            state.Measurements.Select((measurement, index) =>
            {
                var declared = applicable?.Mappings.FirstOrDefault(item => item.Input == index + 1);
                return new HistoricalInput(index + 1, Finite(measurement.PeakDbfs), Finite(measurement.RmsDbfs),
                    Finite(measurement.CrestFactorDb), measurement.NearFullScaleSamples, measurement.IsSilent,
                    declared?.ConsoleChannel, declared?.TapPoint, declared?.InstrumentRole);
            }).ToArray(), state.CaptureId, applicable?.Revision, applicable is null ? null : monitoredConsoleIp,
            applicable is null || monitoredConsoleIp is null ? null : monitorStartedAt,
            state.CaptureId.HasValue ? state.ContinuityEpoch : null);
        lock (_gate)
        {
            if (_entries.Count > 0 && _entries[^1].ObservedAt >= entry.ObservedAt) return false;
            var updated = _entries.Append(entry).TakeLast(MaximumEntries).ToArray();
            if (_path is not null)
            {
                var directory = Path.GetDirectoryName(_path)
                    ?? throw new InvalidOperationException("Audio history requires a parent directory.");
                Directory.CreateDirectory(directory);
                var temporary = _path + ".tmp";
                File.WriteAllText(temporary, JsonSerializer.Serialize(updated));
                File.Move(temporary, _path, true);
            }
            _entries = updated;
            return true;
        }
    }

    public IReadOnlyList<AudioHistoryEntry> Recent(int limit)
    {
        if (limit is < 1 or > MaximumEntries) throw new ArgumentOutOfRangeException(nameof(limit));
        lock (_gate) return _entries.TakeLast(limit).Reverse().ToArray();
    }

    private static double? Finite(double value) => double.IsFinite(value) ? value : null;
}
