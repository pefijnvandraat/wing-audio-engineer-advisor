using System.Text.Json;
using WingAudioEngineerBridge.Console;

namespace WingAudioEngineerBridge.Analysis;

public sealed record ConsoleObservation(string IpAddress, ReadOnlyChannelSnapshot Snapshot);
public sealed record ConsoleChange(string IpAddress, int Channel, string Field, string Before, string After, DateTimeOffset ObservedAt);

public sealed class ConsoleStateStore
{
    private readonly object _gate = new();
    private readonly Dictionary<(string Ip, int Channel), ReadOnlyChannelSnapshot> _channels = new();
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
    }

    public void Save(string ipAddress, ReadOnlyChannelSnapshot state)
    {
        lock (_gate)
        {
            var key = (ipAddress, state.Channel);
            if (_channels.TryGetValue(key, out var previous))
            {
                RecordChange(ipAddress, state, "name", previous.Name, state.Name);
                RecordChange(ipAddress, state, "fader (dB)", previous.FaderDb.ToString("R", System.Globalization.CultureInfo.InvariantCulture), state.FaderDb.ToString("R", System.Globalization.CultureInfo.InvariantCulture));
                RecordChange(ipAddress, state, "mute", previous.Muted.ToString(), state.Muted.ToString());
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

    public IReadOnlyList<ConsoleChange> Changes()
    {
        lock (_gate) return _changes.Reverse().ToArray();
    }

    public string CreatePromptContext()
    {
        var now = DateTimeOffset.UtcNow;
        var observations = Observations().OrderByDescending(observation => observation.Snapshot.RetrievedAt).ToArray();
        var channels = observations.Take(40).Select(observation => new
        {
            observation.IpAddress,
            observation.Snapshot.Channel,
            observation.Snapshot.Name,
            observation.Snapshot.FaderDb,
            observation.Snapshot.Muted,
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
        return JsonSerializer.Serialize(new
        {
            source = "Only queried WING console settings; this is not audio measurement.",
            generatedAt = now,
            truncated = observations.Length > 40,
            channels
        });
    }

    private static string Freshness(DateTimeOffset? observedAt, DateTimeOffset now) =>
        observedAt.HasValue && observedAt <= now && now - observedAt <= TimeSpan.FromSeconds(30) ? "CURRENT" : "STALE";

    private void RecordChange(string ip, ReadOnlyChannelSnapshot state, string field, string before, string after)
    {
        if (before == after) return;
        if (_changes.Count == 1000) _changes.Dequeue();
        _changes.Enqueue(new ConsoleChange(ip, state.Channel, field, before, after, state.RetrievedAt));
    }

    private void Persist()
    {
        if (_path is null) return;
        var directory = Path.GetDirectoryName(_path)
            ?? throw new InvalidOperationException("Console history requires a parent directory.");
        Directory.CreateDirectory(directory);
        var saved = new PersistedConsoleHistory(
            _channels.Select(pair => new ConsoleObservation(pair.Key.Ip, pair.Value)).ToArray(),
            _changes.ToArray());
        var temporary = _path + ".tmp";
        File.WriteAllText(temporary, JsonSerializer.Serialize(saved));
        File.Move(temporary, _path, true);
    }

    private sealed record PersistedConsoleHistory(
        IReadOnlyList<ConsoleObservation> Observations,
        IReadOnlyList<ConsoleChange> Changes);
}

public sealed record CopilotChatRequest(string Question, bool Consent, bool IncludeAudio = false);
