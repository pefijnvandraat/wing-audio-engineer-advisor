using WingAudioEngineerBridge.Console;
using WingAudioEngineerBridge.Services;

namespace WingAudioEngineerBridge.Analysis;

public sealed record InspectorSend(string Destination, bool? Enabled, double? LevelDb, bool Silence, string? Mode);
public sealed record InspectorInsert(string Position, bool? Enabled, string? Slot, string? Mode);
public sealed record ChannelInspectorResult(bool Available, int Channel, DateTimeOffset? ObservedAt,
    IReadOnlyList<InspectorSend> Sends, IReadOnlyList<InspectorInsert> Inserts, string Notice);

public static class ChannelInspector
{
    public static ChannelInspectorResult Create(ConsoleStateStore store, ConsoleMonitorStatus monitor, int channel, DateTimeOffset now)
    {
        ChannelInspectorResult Unavailable(string reason) =>
            new(false, channel, null, Array.Empty<InspectorSend>(), Array.Empty<InspectorInsert>(), reason);
        if (channel is < 1 or > 40) return Unavailable("Channel is outside the supported range.");
        if (!monitor.Active || monitor.LastError is not null || monitor.IpAddress is null ||
            !monitor.StartedAt.HasValue || monitor.StartedAt > now || !monitor.LastSuccess.HasValue ||
            monitor.LastSuccess < monitor.StartedAt || monitor.LastSuccess > now ||
            now - monitor.LastSuccess > TimeSpan.FromSeconds(30) || !monitor.Channels.Contains(channel))
            return Unavailable("Channel is not in the active, healthy monitoring session.");
        var dump = store.Dumps().FirstOrDefault(item =>
            item.IpAddress == monitor.IpAddress && item.Snapshot.Channel == channel)?.Snapshot;
        if (dump is null || dump.RetrievedAt < monitor.StartedAt || dump.RetrievedAt > now ||
            now - dump.RetrievedAt > TimeSpan.FromSeconds(30))
            return Unavailable("A fresh monitored channel node is unavailable.");

        var fields = dump.Fields;
        bool? Flag(string key) => fields.TryGetValue(key, out var item) && !item.Quoted
            ? item.Text switch { "0" => false, "1" => true, _ => null } : null;
        string? Choice(string key, IReadOnlyCollection<string> allowed) =>
            fields.TryGetValue(key, out var item) && allowed.Contains(item.Text, StringComparer.Ordinal) ? item.Text : null;
        (double? Level, bool Silence) Level(string key)
        {
            if (!fields.TryGetValue(key, out var item) || !WingNodeDump.TryNumber(item, out var value)) return (null, false);
            if (double.IsNegativeInfinity(value)) return (null, true);
            return value is >= -144 and <= 10 ? (value, false) : (null, false);
        }

        var sends = new List<InspectorSend>();
        void AddSend(string prefix, string destination, bool main)
        {
            var enabled = Flag($"{prefix}.on");
            var (level, silence) = Level($"{prefix}.lvl");
            var pre = main ? Flag($"{prefix}.pre") : null;
            var mode = main ? pre switch { true => "PRE", false => "POST", _ => null }
                : Choice($"{prefix}.mode", new[] { "PRE", "POST", "GRP" });
            if (enabled.HasValue || level.HasValue || silence || mode is not null)
                sends.Add(new(destination, enabled, level, silence, mode));
        }
        for (var number = 1; number <= 4; number++) AddSend($"main.{number}", $"Main {number}", true);
        for (var number = 1; number <= 16; number++) AddSend($"send.{number}", $"Bus {number}", false);

        var slots = Enumerable.Range(1, 16).Select(number => $"FX{number}").Prepend("NONE").ToArray();
        var inserts = new List<InspectorInsert>();
        foreach (var (prefix, position) in new[] { ("preins", "Pre-insert"), ("postins", "Post-insert") })
        {
            var enabled = Flag($"{prefix}.on");
            var slot = Choice($"{prefix}.ins", slots);
            var mode = prefix == "postins" ? Choice($"{prefix}.mode", new[] { "FX", "AUTO_X", "AUTO_Y" }) : null;
            if (enabled.HasValue || slot is not null || mode is not null) inserts.Add(new(position, enabled, slot, mode));
        }
        return new(true, channel, dump.RetrievedAt, sends, inserts,
            "Current monitored node data; values are saved controls, not reflected or verified routing. Insert status is not included in node reads.");
    }
}
