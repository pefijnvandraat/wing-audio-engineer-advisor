namespace WingAudioEngineerBridge.Analysis;

public sealed record AudioChangeComparison(ConsoleChange Change, string Status, int? Input,
    DateTimeOffset? BeforeAt, DateTimeOffset? AfterAt, double? BeforeRmsDbfs, double? AfterRmsDbfs,
    double? RmsDifferenceDb, string? TapPoint, string Notice);

public static class AudioChangeComparisons
{
    private static readonly TimeSpan MaximumDistance = TimeSpan.FromSeconds(20);
    private const string Notice = "Single sampled buffers, not continuous averages. Mapping and tap point are user-declared and hardware-unverified. The change occurred at an unknown time between the two console reads; source performance or other changes may explain any difference.";

    public static IReadOnlyList<AudioChangeComparison> Create(IReadOnlyList<ConsoleChange> changes,
        IReadOnlyList<AudioHistoryEntry> history)
    {
        var samples = history.Where(entry => entry.CaptureId.HasValue && entry.MappingRevision.HasValue && entry.ContinuityEpoch.HasValue &&
                entry.ConsoleIp is not null && entry.MonitorStartedAt.HasValue)
            .SelectMany(entry => entry.Inputs.Where(input => input.ConsoleChannel.HasValue)
                .Select(input => (Entry: entry, Input: input)))
            .GroupBy(item => (item.Entry.ConsoleIp!, Channel: item.Input.ConsoleChannel!.Value))
            .ToDictionary(group => group.Key, group => group.OrderBy(item => item.Entry.ObservedAt).ToArray());
        var results = new List<AudioChangeComparison>();
        foreach (var change in changes)
        {
            if (!change.PreviouslyObservedAt.HasValue || change.PreviouslyObservedAt > change.ObservedAt ||
                change.ObservedAt - change.PreviouslyObservedAt > TimeSpan.FromSeconds(60) ||
                !samples.TryGetValue((change.IpAddress, change.Channel), out var candidates))
            {
                results.Add(Unavailable(change));
                continue;
            }
            var before = candidates.Where(item => item.Entry.ObservedAt <= change.PreviouslyObservedAt &&
                change.PreviouslyObservedAt - item.Entry.ObservedAt <= MaximumDistance &&
                item.Entry.MonitorStartedAt <= change.PreviouslyObservedAt).ToArray();
            var after = candidates.Where(item => item.Entry.ObservedAt >= change.ObservedAt &&
                item.Entry.ObservedAt - change.ObservedAt <= MaximumDistance).ToArray();
            var pairs = from left in before
                        from right in after
                        where left.Input.Input == right.Input.Input &&
                            left.Entry.CaptureId == right.Entry.CaptureId &&
                            left.Entry.ContinuityEpoch == right.Entry.ContinuityEpoch &&
                            left.Entry.MappingRevision == right.Entry.MappingRevision &&
                            left.Entry.MonitorStartedAt == right.Entry.MonitorStartedAt &&
                            left.Entry.SampleRate == right.Entry.SampleRate &&
                            left.Entry.BufferFrames == right.Entry.BufferFrames &&
                            left.Entry.Overruns == right.Entry.Overruns
                        orderby (change.PreviouslyObservedAt.Value - left.Entry.ObservedAt) +
                            (right.Entry.ObservedAt - change.ObservedAt)
                        select (Before: left, After: right);
            var selected = pairs.GroupBy(pair => pair.Before.Input.Input).Select(group => group.First()).ToArray();
            if (selected.Length == 0)
            {
                results.Add(Unavailable(change));
                continue;
            }
            foreach (var pair in selected)
            {
                var beforeRms = pair.Before.Input.RmsDbfs;
                var afterRms = pair.After.Input.RmsDbfs;
                results.Add(new AudioChangeComparison(change, "PAIRED SAMPLE BUFFERS", pair.Before.Input.Input,
                    pair.Before.Entry.ObservedAt, pair.After.Entry.ObservedAt, beforeRms, afterRms,
                    beforeRms.HasValue && afterRms.HasValue ? afterRms - beforeRms : null,
                    pair.Before.Input.TapPoint, Notice));
            }
        }
        return results;
    }

    private static AudioChangeComparison Unavailable(ConsoleChange change) => new(change,
        "UNAVAILABLE: matching before/after samples or observation times are missing", null,
        null, null, null, null, null, null, Notice);
}
