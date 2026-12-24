using System.Text.Json;
using WingAudioEngineerBridge.Console;

namespace WingAudioEngineerBridge.Analysis;

public sealed record ConsoleObservation(string IpAddress, ReadOnlyChannelSnapshot Snapshot);
public sealed record ConsoleProcessingObservation(string IpAddress, ReadOnlyChannelProcessing Snapshot);
public sealed record ConsoleDumpObservation(string IpAddress, ReadOnlyChannelDump Snapshot);
public sealed record ConsoleChange(string IpAddress, int Channel, string Field, string Before, string After,
    DateTimeOffset ObservedAt, DateTimeOffset? PreviouslyObservedAt = null);

public sealed class ConsoleStateStore
{
    private readonly object _gate = new();
    private readonly Dictionary<(string Ip, int Channel), ReadOnlyChannelSnapshot> _channels = new();
    private readonly Dictionary<(string Ip, int Channel), ReadOnlyChannelProcessing> _processing = new();
    private readonly Dictionary<(string Ip, int Channel), ReadOnlyChannelDump> _dumps = new();
    private readonly Queue<ConsoleChange> _changes = new();
    private readonly string? _path;

    public ConsoleStateStore(string? path = null)
    {
        _path = path;
        if (path is null || !File.Exists(path)) return;
        var saved = JsonSerializer.Deserialize<PersistedConsoleHistory>(File.ReadAllText(path))
            ?? throw new InvalidDataException("Console history file is empty or invalid.");
        if (saved.Observations is null || saved.Changes is null)
            throw new InvalidDataException("Console history file is missing required fields.");
        foreach (var observation in saved.Observations.TakeLast(1000))
            _channels[(observation.IpAddress, observation.Snapshot.Channel)] = observation.Snapshot;
        foreach (var change in saved.Changes.TakeLast(1000))
            _changes.Enqueue(change);
        foreach (var observation in (saved.Processing ?? Array.Empty<ConsoleProcessingObservation>()).TakeLast(1000))
            _processing[(observation.IpAddress, observation.Snapshot.Channel)] = observation.Snapshot;
    }

    public void Save(string ipAddress, ReadOnlyChannelSnapshot state)
    {
        lock (_gate)
        {
            var key = (ipAddress, state.Channel);
            if (_channels.TryGetValue(key, out var previous))
            {
                RecordChange(ipAddress, state.Channel, "effective name", previous.Name, state.Name,
                    state.NameRetrievedAt ?? state.RetrievedAt, state.NameRetrievedAt.HasValue ? previous.NameRetrievedAt : null);
                RecordChange(ipAddress, state.Channel, "effective fader (dB)", previous.FaderDb.ToString("R", System.Globalization.CultureInfo.InvariantCulture),
                    state.FaderDb.ToString("R", System.Globalization.CultureInfo.InvariantCulture),
                    state.FaderRetrievedAt ?? state.RetrievedAt, state.FaderRetrievedAt.HasValue ? previous.FaderRetrievedAt : null);
                RecordChange(ipAddress, state.Channel, "effective mute", previous.Muted.ToString(), state.Muted.ToString(),
                    state.MuteRetrievedAt ?? state.RetrievedAt, state.MuteRetrievedAt.HasValue ? previous.MuteRetrievedAt : null);
                if (previous.EffectiveMute.HasValue && state.EffectiveMute.HasValue)
                    RecordChange(ipAddress, state.Channel, "effective mute code", previous.EffectiveMute.Value.ToString(),
                        state.EffectiveMute.Value.ToString(), state.MuteRetrievedAt ?? state.RetrievedAt,
                        state.MuteRetrievedAt.HasValue ? previous.MuteRetrievedAt : null);
            }
            _channels[key] = state;
            if (_channels.Count > 1000)
            {
                var oldest = _channels.MinBy(pair => pair.Value.RetrievedAt).Key;
                _channels.Remove(oldest);
            }
            Persist();
        }
    }

    public IReadOnlyList<ConsoleObservation> Observations()
    {
        lock (_gate)
            return _channels.Select(pair => new ConsoleObservation(pair.Key.Ip, pair.Value))
                .OrderBy(item => item.IpAddress).ThenBy(item => item.Snapshot.Channel).ToArray();
    }

    public void SaveProcessing(string ipAddress, ReadOnlyChannelProcessing state)
    {
        lock (_gate)
        {
            var key = (ipAddress, state.Channel);
            if (_processing.TryGetValue(key, out var previous))
            {
                RecordChange(ipAddress, state.Channel, "input group", previous.InputGroup.Value, state.InputGroup.Value, state.InputGroup.RetrievedAt, previous.InputGroup.RetrievedAt);
                RecordChange(ipAddress, state.Channel, "input index", previous.InputIndex.Value.ToString(), state.InputIndex.Value.ToString(), state.InputIndex.RetrievedAt, previous.InputIndex.RetrievedAt);
                RecordChange(ipAddress, state.Channel, "EQ enabled", previous.EqEnabled.Value.ToString(), state.EqEnabled.Value.ToString(), state.EqEnabled.RetrievedAt, previous.EqEnabled.RetrievedAt);
                RecordChange(ipAddress, state.Channel, "EQ model", previous.EqModel.Value, state.EqModel.Value, state.EqModel.RetrievedAt, previous.EqModel.RetrievedAt);
                RecordChange(ipAddress, state.Channel, "dynamics enabled", previous.DynamicsEnabled.Value.ToString(), state.DynamicsEnabled.Value.ToString(), state.DynamicsEnabled.RetrievedAt, previous.DynamicsEnabled.RetrievedAt);
                RecordChange(ipAddress, state.Channel, "dynamics model", previous.DynamicsModel.Value, state.DynamicsModel.Value, state.DynamicsModel.RetrievedAt, previous.DynamicsModel.RetrievedAt);
                if (previous.LowCutEnabled is { } oldLowCut && state.LowCutEnabled is { } lowCut)
                    RecordChange(ipAddress, state.Channel, "low cut enabled", oldLowCut.Value.ToString(), lowCut.Value.ToString(), lowCut.RetrievedAt, oldLowCut.RetrievedAt);
                if (previous.LowCutFrequencyHz is { } oldFrequency && state.LowCutFrequencyHz is { } frequency)
                    RecordChange(ipAddress, state.Channel, "low cut frequency (Hz)",
                        oldFrequency.Value.ToString("R", System.Globalization.CultureInfo.InvariantCulture),
                        frequency.Value.ToString("R", System.Globalization.CultureInfo.InvariantCulture), frequency.RetrievedAt, oldFrequency.RetrievedAt);
            }
            _processing[key] = state;
            if (_processing.Count > 1000)
                _processing.Remove(_processing.MinBy(pair => pair.Value.DynamicsModel.RetrievedAt).Key);
            Persist();
        }
    }

    public IReadOnlyList<ConsoleProcessingObservation> Processing()
    {
        lock (_gate)
            return _processing.Select(pair => new ConsoleProcessingObservation(pair.Key.Ip, pair.Value))
                .OrderBy(item => item.IpAddress).ThenBy(item => item.Snapshot.Channel).ToArray();
    }

    public void SaveDump(string ipAddress, ReadOnlyChannelDump dump)
    {
        lock (_gate)
        {
            _dumps[(ipAddress, dump.Channel)] = dump;
            if (_dumps.Count > 1000)
                _dumps.Remove(_dumps.MinBy(pair => pair.Value.RetrievedAt).Key);
        }
    }

    public IReadOnlyList<ConsoleDumpObservation> Dumps()
    {
        lock (_gate)
            return _dumps.Select(pair => new ConsoleDumpObservation(pair.Key.Ip, pair.Value)).ToArray();
    }

    public void RemoveDump(string ipAddress, int channel)
    {
        lock (_gate) _dumps.Remove((ipAddress, channel));
    }

    public IReadOnlyList<ConsoleChange> Changes()
    {
        lock (_gate) return _changes.Reverse().ToArray();
    }

    public string CreatePromptContext(string? monitoredIp, DateTimeOffset? startedAt, IReadOnlyCollection<int>? monitoredChannels)
    {
        var now = DateTimeOffset.UtcNow;
        var available = monitoredIp is not null && startedAt.HasValue && monitoredChannels is not null;
        var observations = Observations().Where(observation => available && observation.IpAddress == monitoredIp &&
            monitoredChannels!.Contains(observation.Snapshot.Channel) &&
            observation.Snapshot.NameRetrievedAt >= startedAt && observation.Snapshot.FaderRetrievedAt >= startedAt &&
            observation.Snapshot.MuteRetrievedAt >= startedAt)
            .OrderByDescending(observation => observation.Snapshot.RetrievedAt).ToArray();
        var channels = observations.Take(40).Select(observation => new
        {
            observation.Snapshot.Channel,
            observation.Snapshot.Name,
            observation.Snapshot.FaderDb,
            observation.Snapshot.Muted,
            observation.Snapshot.EffectiveMute,
            effectiveValueNotice = "Name, fader and mute are effective readings; they can reflect linked sources or groups and are not necessarily strip controls.",
            observation.Snapshot.RetrievedAt,
            observation.Snapshot.Source,
            observation.Snapshot.NameRetrievedAt,
            observation.Snapshot.FaderRetrievedAt,
            observation.Snapshot.MuteRetrievedAt,
            nameFreshness = Freshness(observation.Snapshot.NameRetrievedAt, now),
            faderFreshness = Freshness(observation.Snapshot.FaderRetrievedAt, now),
            muteFreshness = Freshness(observation.Snapshot.MuteRetrievedAt, now),
            freshness = new[] { observation.Snapshot.NameRetrievedAt, observation.Snapshot.FaderRetrievedAt, observation.Snapshot.MuteRetrievedAt }
                .All(time => Freshness(time, now) == "CURRENT") ? "CURRENT" : "STALE",
            observation.Snapshot.Verification
        }).ToArray();
        var processing = Processing().Where(observation => available && observation.IpAddress == monitoredIp &&
            monitoredChannels!.Contains(observation.Snapshot.Channel) &&
            observation.Snapshot.InputGroup.RetrievedAt >= startedAt &&
            observation.Snapshot.InputIndex.RetrievedAt >= startedAt &&
            observation.Snapshot.EqEnabled.RetrievedAt >= startedAt &&
            observation.Snapshot.EqModel.RetrievedAt >= startedAt &&
            observation.Snapshot.DynamicsEnabled.RetrievedAt >= startedAt &&
            observation.Snapshot.DynamicsModel.RetrievedAt >= startedAt).Take(40).Select(observation => new
        {
            observation.Snapshot.Channel,
            inputGroup = WithFreshness(observation.Snapshot.InputGroup, now),
            inputIndex = WithFreshness(observation.Snapshot.InputIndex, now),
            eqEnabled = WithFreshness(observation.Snapshot.EqEnabled, now),
            eqModel = WithFreshness(observation.Snapshot.EqModel, now),
            dynamicsEnabled = WithFreshness(observation.Snapshot.DynamicsEnabled, now),
            dynamicsModel = WithFreshness(observation.Snapshot.DynamicsModel, now),
            lowCutEnabled = observation.Snapshot.LowCutEnabled?.RetrievedAt >= startedAt ? WithFreshness(observation.Snapshot.LowCutEnabled, now) : null,
            lowCutFrequencyHz = observation.Snapshot.LowCutFrequencyHz?.RetrievedAt >= startedAt ? WithFreshness(observation.Snapshot.LowCutFrequencyHz, now) : null,
            observation.Snapshot.Verification
        }).ToArray();
        return JsonSerializer.Serialize(new
        {
            source = "Only readings from the currently monitored console and session are included; this is not audio measurement. Freshness describes age, not connection status, and values may have changed. The main input connection may not be selected; model-specific settings were not queried.",
            generatedAt = now,
            truncated = observations.Length > 40,
            channels,
            processing
        });
    }

    private static object? WithFreshness<T>(TimedConsoleValue<T>? value, DateTimeOffset now) =>
        value is null ? null : new { value = value.Value, value.RetrievedAt, freshness = Freshness(value.RetrievedAt, now) };

    private static string Freshness(DateTimeOffset? observedAt, DateTimeOffset now) =>
        observedAt.HasValue && observedAt <= now && now - observedAt <= TimeSpan.FromSeconds(30) ? "CURRENT" : "STALE";

    private void RecordChange(string ip, int channel, string field, string before, string after,
        DateTimeOffset observedAt, DateTimeOffset? previouslyObservedAt)
    {
        if (before == after) return;
        if (_changes.Count == 1000) _changes.Dequeue();
        _changes.Enqueue(new ConsoleChange(ip, channel, field, before, after, observedAt, previouslyObservedAt));
    }

    private void Persist()
    {
        if (_path is null) return;
        var directory = Path.GetDirectoryName(_path)
            ?? throw new InvalidOperationException("Console history requires a parent directory.");
        Directory.CreateDirectory(directory);
        var saved = new PersistedConsoleHistory(
            _channels.Select(pair => new ConsoleObservation(pair.Key.Ip, pair.Value)).ToArray(),
            _changes.ToArray(),
            _processing.Select(pair => new ConsoleProcessingObservation(pair.Key.Ip, pair.Value)).ToArray());
        var temporary = _path + ".tmp";
        File.WriteAllText(temporary, JsonSerializer.Serialize(saved));
        File.Move(temporary, _path, true);
    }

    private sealed record PersistedConsoleHistory(
        IReadOnlyList<ConsoleObservation> Observations,
        IReadOnlyList<ConsoleChange> Changes,
        IReadOnlyList<ConsoleProcessingObservation>? Processing = null);
}

public sealed record CopilotChatRequest(string Question, bool Consent, bool IncludeAudio = false);
