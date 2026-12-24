using System.Text.Json;

namespace WingAudioEngineerBridge.Analysis;

public sealed record AdviceTransition(string Status, DateTimeOffset At, string Reason);
public sealed record TrackedAdvice(Guid Id, Guid CaptureId, string Group, string Kind, int Input,
    int? RelatedInput, string Severity, string Message, string Source, DateTimeOffset FirstSeenAt,
    DateTimeOffset LastSeenAt, string Status, IReadOnlyList<AdviceTransition> Transitions,
    string? Evidence = null, string? Interpretation = null, string? SuggestedAction = null,
    string? Confidence = null, string? Verification = null);

public sealed class AdviceTracker
{
    public const int MaximumEntries = 500;
    private readonly object _gate = new();
    private readonly string? _path;
    private List<TrackedAdvice> _entries = new();
    private Dictionary<(Guid Capture, string Group), DateTimeOffset> _lastEvaluated = new();
    private Dictionary<Guid, int> _missing = new();

    public AdviceTracker(string? path = null)
    {
        _path = path;
        if (path is null || !File.Exists(path)) return;
        _entries = (JsonSerializer.Deserialize<TrackedAdvice[]>(File.ReadAllText(path))
            ?? throw new InvalidDataException("Advice history is empty or invalid.")).TakeLast(MaximumEntries).ToList();
    }

    public IReadOnlyList<TrackedAdvice> Entries()
    {
        lock (_gate) return _entries.OrderByDescending(item => item.LastSeenAt).ToArray();
    }

    public void BreakContinuity()
    {
        lock (_gate)
        {
            _lastEvaluated.Clear();
            _missing.Clear();
        }
    }

    public void BreakContinuity(Guid captureId, string group)
    {
        lock (_gate)
        {
            _lastEvaluated.Remove((captureId, group));
            foreach (var entry in _entries.Where(entry => entry.CaptureId == captureId && entry.Group == group))
                _missing.Remove(entry.Id);
        }
    }

    public bool Observe(Guid captureId, string group, DateTimeOffset evaluatedAt, IReadOnlyList<AudioAdvice> advice)
    {
        if (captureId == Guid.Empty || group is not ("LEVEL" or "SPECTRAL") ||
            advice.Any(item => item.Input is < 1 or > 48 || item.RelatedInput is < 1 or > 48 ||
                item.ObservedAt != evaluatedAt || !item.Source.StartsWith("ASIO input", StringComparison.Ordinal) ||
                !BelongsToGroup(item.Kind, group)))
            throw new ArgumentException("Only a complete, attributed ASIO advice window can be tracked.");
        lock (_gate)
        {
            var groupKey = (captureId, group);
            if (_lastEvaluated.TryGetValue(groupKey, out var previous) && evaluatedAt <= previous) return false;
            var contiguous = previous != default && evaluatedAt - previous <= TimeSpan.FromSeconds(2.5);
            var updated = _entries.ToList();
            var missing = new Dictionary<Guid, int>(_missing);
            var seen = new HashSet<Guid>();
            foreach (var item in advice)
            {
                var index = updated.FindLastIndex(entry => entry.CaptureId == captureId && entry.Group == group &&
                    entry.Kind == item.Kind && entry.Input == item.Input && entry.RelatedInput == item.RelatedInput);
                TrackedAdvice entry;
                if (index < 0)
                {
                    entry = new TrackedAdvice(Guid.NewGuid(), captureId, group, item.Kind!, item.Input, item.RelatedInput,
                        item.Severity, item.Message, item.Source, evaluatedAt, evaluatedAt, "NEW",
                        new[] { new AdviceTransition("NEW", evaluatedAt, "Observed") }, item.Evidence, item.Interpretation,
                        item.SuggestedAction, item.Confidence, item.Verification);
                    updated.Add(entry);
                }
                else
                {
                    var escalated = SeverityRank(item.Severity) > SeverityRank(updated[index].Severity);
                    entry = updated[index] with { Severity = item.Severity, Message = item.Message,
                        Source = item.Source, LastSeenAt = evaluatedAt, Evidence = item.Evidence,
                        Interpretation = item.Interpretation, SuggestedAction = item.SuggestedAction,
                        Confidence = item.Confidence, Verification = item.Verification };
                    if (entry.Status == "RESOLVED")
                        entry = Transition(entry, "NEW", evaluatedAt, "Observed again");
                    else if (escalated && entry.Status != "NEW")
                        entry = Transition(entry, "NEW", evaluatedAt, "Severity increased");
                    updated[index] = entry;
                }
                seen.Add(entry.Id);
                missing.Remove(entry.Id);
            }
            for (var index = 0; index < updated.Count; index++)
            {
                var entry = updated[index];
                if (entry.CaptureId != captureId || entry.Group != group || entry.Status == "RESOLVED" || seen.Contains(entry.Id))
                    continue;
                var count = contiguous ? missing.GetValueOrDefault(entry.Id) + 1 : 0;
                missing[entry.Id] = count;
                if (count >= 3)
                {
                    updated[index] = Transition(entry, "RESOLVED", evaluatedAt, "Not observed in three consecutive evaluated windows");
                    missing.Remove(entry.Id);
                }
            }
            updated = updated.OrderBy(item => item.LastSeenAt).TakeLast(MaximumEntries).ToList();
            Persist(updated);
            _entries = updated;
            var validIds = updated.Where(entry => entry.CaptureId == captureId).Select(entry => entry.Id).ToHashSet();
            foreach (var id in missing.Keys.Where(id => !validIds.Contains(id)).ToArray()) missing.Remove(id);
            _missing = missing;
            _lastEvaluated[groupKey] = evaluatedAt;
            foreach (var key in _lastEvaluated.Keys.Where(key => key.Capture != captureId).ToArray())
                _lastEvaluated.Remove(key);
            return true;
        }
    }

    public TrackedAdvice SetStatus(Guid id, string status, DateTimeOffset now)
    {
        if (status is not ("ACKNOWLEDGED" or "MONITORING" or "RESOLVED"))
            throw new ArgumentException("Choose ACKNOWLEDGED, MONITORING, or RESOLVED.");
        lock (_gate)
        {
            var updated = _entries.ToList();
            var index = updated.FindIndex(entry => entry.Id == id);
            if (index < 0) throw new KeyNotFoundException("Advice was not found.");
            var entry = updated[index];
            if (entry.Status == "RESOLVED" && status != "RESOLVED")
                throw new InvalidOperationException("Resolved advice can reopen only when it is observed again.");
            if (entry.Status == status) return entry;
            entry = Transition(entry, status, now, "User action");
            updated[index] = entry;
            Persist(updated);
            _entries = updated;
            return entry;
        }
    }

    private static bool BelongsToGroup(string? kind, string group) => group == "LEVEL"
        ? kind is "PEAK" or "LOW_CREST"
        : kind is "LOW_FREQUENCY" or "SUSTAINED_TONE" or "POSSIBLE_FEEDBACK_GROWTH" or "SPECTRAL_OVERLAP";
    private static int SeverityRank(string severity) => severity switch { "HIGH" => 2, "WARNING" => 1, _ => 0 };

    private static TrackedAdvice Transition(TrackedAdvice entry, string status, DateTimeOffset at, string reason) =>
        entry with { Status = status, Transitions = entry.Transitions.Append(new AdviceTransition(status, at, reason)).TakeLast(32).ToArray() };

    private void Persist(IReadOnlyList<TrackedAdvice> entries)
    {
        if (_path is null) return;
        var directory = Path.GetDirectoryName(_path)
            ?? throw new InvalidOperationException("Advice history requires a parent directory.");
        Directory.CreateDirectory(directory);
        var temporary = _path + ".tmp";
        File.WriteAllText(temporary, JsonSerializer.Serialize(entries));
        File.Move(temporary, _path, true);
    }
}
