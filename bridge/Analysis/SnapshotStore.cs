using System.Text.Json;
using WingAudioEngineerBridge.Services;

namespace WingAudioEngineerBridge.Analysis;

public sealed record SnapshotChannel(int Channel, IReadOnlyDictionary<string, JsonElement> Fields);
public sealed record SnapshotUsbSlot(int Slot, string? Group, int? Input);
public sealed record SnapshotMain(int Number, string? Name);
public sealed record SnapshotSummary(string Format, string? CreatorFirmware, string? UsbMode, int? SavedSampleRate,
    IReadOnlyList<SnapshotUsbSlot> UsbOutputs, IReadOnlyList<SnapshotMain> MainOutputs, int AssignedUsbOutputs, int UnknownUsbOutputs,
    int SharedMain1And3, int SharedMainEvaluated, IReadOnlyList<SnapshotChannel> Channels,
    DateTimeOffset ImportedAt, JsonElement RawDocument);
public sealed record SnapshotComparison(int Channel, string Field, string Status, JsonElement SnapshotValue,
    object? LiveValue, DateTimeOffset? LiveAt);

public sealed class SnapshotStore
{
    public const int MaximumBytes = 1024 * 1024;
    private SnapshotSummary? _current;
    public SnapshotSummary? Current => Volatile.Read(ref _current);
    public void Remove() => Volatile.Write(ref _current, null);
    public SnapshotSummary Import(ReadOnlyMemory<byte> bytes)
    {
        var parsed = Parse(bytes);
        Volatile.Write(ref _current, parsed);
        return parsed;
    }

    public static SnapshotSummary Parse(ReadOnlyMemory<byte> bytes)
    {
        if (bytes.IsEmpty || bytes.Length > MaximumBytes)
            throw new ArgumentException("Snapshot must be nonempty and no larger than 1 MiB.");
        if (bytes.Span.StartsWith(new byte[] { 0xef, 0xbb, 0xbf })) bytes = bytes[3..];
        using var document = JsonDocument.Parse(bytes, new JsonDocumentOptions { MaxDepth = 48 });
        var root = document.RootElement;
        RejectDuplicates(root);
        if (Text(root, "type") != "snapshot.8" || !Object(root, "ae_data", out var data) ||
            !Object(data, "ch", out var channelsNode))
            throw new ArgumentException("Unsupported snapshot format or missing channel data.");
        var channels = new List<SnapshotChannel>();
        var channelNumbers = new HashSet<int>();
        var shared = 0;
        var evaluated = 0;
        foreach (var channel in channelsNode.EnumerateObject())
        {
            if (!int.TryParse(channel.Name, out var number) || number is < 1 or > 40 ||
                channel.Value.ValueKind != JsonValueKind.Object || !channelNumbers.Add(number))
                throw new ArgumentException("Invalid snapshot channel structure.");
            var fields = new Dictionary<string, JsonElement>();
            foreach (var path in new[] { "name", "mute", "fdr", "flt.lc", "flt.lcf", "eq.on", "eq.mdl",
                "dyn.on", "dyn.mdl", "in.conn.grp", "in.conn.in", "in.conn.altgrp", "in.conn.altin",
                "in.set.srcauto", "in.set.altsrc", "main.1.on", "main.3.on" })
                if (TryPath(channel.Value, path, out var value) &&
                    value.ValueKind is not (JsonValueKind.Object or JsonValueKind.Array))
                    fields.Add(path, value.Clone());
            foreach (var nodeName in new[] { "eq", "dyn" })
            {
                if (!Object(channel.Value, nodeName, out var node)) continue;
                foreach (var property in node.EnumerateObject())
                    if (property.Value.ValueKind is not (JsonValueKind.Object or JsonValueKind.Array))
                        fields.TryAdd($"{nodeName}.{property.Name}", property.Value.Clone());
            }
            if (TryBoolean(fields, "main.1.on", out var first) && TryBoolean(fields, "main.3.on", out var third))
            {
                evaluated++;
                if (first && third) shared++;
            }
            channels.Add(new SnapshotChannel(number, fields));
        }
        channels.Sort((left, right) => left.Channel.CompareTo(right.Channel));
        var slots = new List<SnapshotUsbSlot>();
        var slotNumbers = new HashSet<int>();
        if (TryPath(data, "io.out.USB", out var usb) && usb.ValueKind == JsonValueKind.Object)
        {
            foreach (var slot in usb.EnumerateObject())
            {
                if (!int.TryParse(slot.Name, out var number) || number is < 1 or > 48 ||
                    slot.Value.ValueKind != JsonValueKind.Object || !slotNumbers.Add(number))
                    throw new ArgumentException("Invalid USB output slot structure.");
                slots.Add(new SnapshotUsbSlot(number, Text(slot.Value, "grp"), Integer(slot.Value, "in")));
            }
        }
        slots.Sort((left, right) => left.Slot.CompareTo(right.Slot));
        var mains = new List<SnapshotMain>();
        var mainNumbers = new HashSet<int>();
        if (Object(data, "main", out var mainNode))
        {
            foreach (var main in mainNode.EnumerateObject())
            {
                if (!int.TryParse(main.Name, out var number) || number is < 1 or > 4 ||
                    main.Value.ValueKind != JsonValueKind.Object || !mainNumbers.Add(number))
                    throw new ArgumentException("Invalid snapshot main output structure.");
                mains.Add(new SnapshotMain(number, Text(main.Value, "name")));
            }
        }
        mains.Sort((left, right) => left.Number.CompareTo(right.Number));
        Object(root, "ae_globals", out var globals);
        return new SnapshotSummary("snapshot.8", Text(root, "creator_fw"),
            Text(globals, "usbacfg"), Integer(globals, "clkrate"), slots, mains,
            slots.Count(slot => !string.IsNullOrWhiteSpace(slot.Group) && slot.Group != "OFF" && slot.Input.HasValue),
            slots.Count(slot => string.IsNullOrWhiteSpace(slot.Group) || slot.Group != "OFF" && !slot.Input.HasValue),
            shared, evaluated, channels, DateTimeOffset.UtcNow, root.Clone());
    }

    public IReadOnlyList<SnapshotComparison> Compare(ConsoleStateStore states, ConsoleMonitorStatus monitor, DateTimeOffset now)
    {
        var snapshot = Current;
        if (snapshot is null) return Array.Empty<SnapshotComparison>();
        var active = monitor.Active && monitor.LastError is null && monitor.IpAddress is not null && monitor.StartedAt.HasValue;
        var processing = states.Processing().Where(item => active && item.IpAddress == monitor.IpAddress &&
            monitor.Channels.Contains(item.Snapshot.Channel)).ToDictionary(item => item.Snapshot.Channel);
        var dumps = states.Dumps().Where(item => active && item.IpAddress == monitor.IpAddress &&
            monitor.Channels.Contains(item.Snapshot.Channel)).ToDictionary(item => item.Snapshot.Channel);
        var comparisons = new List<SnapshotComparison>();
        foreach (var channel in snapshot.Channels)
        {
            processing.TryGetValue(channel.Channel, out var process);
            dumps.TryGetValue(channel.Channel, out var dump);
            AddSavedControl("name");
            AddSavedControl("mute");
            if (channel.Fields.TryGetValue("fdr", out var fader))
                comparisons.Add(new SnapshotComparison(channel.Channel, "fdr",
                    "SAVED FADER COMPARISON UNSUPPORTED", fader, null, null));
            Add("flt.lc", process?.Snapshot.LowCutEnabled?.Value, process?.Snapshot.LowCutEnabled?.RetrievedAt);
            Add("eq.on", process?.Snapshot.EqEnabled.Value, process?.Snapshot.EqEnabled.RetrievedAt);
            Add("eq.mdl", process?.Snapshot.EqModel.Value, process?.Snapshot.EqModel.RetrievedAt);
            Add("dyn.on", process?.Snapshot.DynamicsEnabled.Value, process?.Snapshot.DynamicsEnabled.RetrievedAt);
            Add("dyn.mdl", process?.Snapshot.DynamicsModel.Value, process?.Snapshot.DynamicsModel.RetrievedAt);

            void AddSavedControl(string field)
            {
                if (!channel.Fields.TryGetValue(field, out var saved)) return;
                var at = dump?.Snapshot.RetrievedAt;
                var fresh = active && at.HasValue && at >= monitor.StartedAt && at <= now &&
                    now - at <= TimeSpan.FromSeconds(30);
                object? value = null;
                if (fresh && dump!.Snapshot.Fields.TryGetValue(field, out var raw))
                    value = field switch
                    {
                        "name" => raw.Text,
                        "mute" when !raw.Quoted && raw.Text == "0" => false,
                        "mute" when !raw.Quoted && raw.Text == "1" => true,
                        _ => null
                    };
                var comparable = field == "name" && saved.ValueKind == JsonValueKind.String ||
                    field == "mute" && saved.ValueKind is JsonValueKind.True or JsonValueKind.False;
                var match = saved.ValueKind switch
                {
                    JsonValueKind.String when value is string text => saved.GetString() == text,
                    JsonValueKind.True when value is bool flag => flag,
                    JsonValueKind.False when value is bool flag => !flag,
                    _ => false
                };
                var status = !comparable ? "SNAPSHOT UNKNOWN" :
                    !fresh ? "SAVED CONTROL UNAVAILABLE OR STALE" :
                    value is null ? "SAVED CONTROL INCOMPATIBLE" : match ? "MATCH" : "DIFFERENT";
                comparisons.Add(new SnapshotComparison(channel.Channel, field, status, saved,
                    fresh ? value : null, fresh ? at : null));
            }

            void Add(string field, object? live, DateTimeOffset? at)
            {
                if (!channel.Fields.TryGetValue(field, out var saved)) return;
                var fresh = active && at.HasValue && at >= monitor.StartedAt && at <= now &&
                    now - at <= TimeSpan.FromSeconds(30);
                var comparable = saved.ValueKind is JsonValueKind.String or JsonValueKind.True or JsonValueKind.False;
                var match = saved.ValueKind switch
                {
                    JsonValueKind.String when live is string text => saved.GetString() == text,
                    JsonValueKind.True when live is bool flag => flag,
                    JsonValueKind.False when live is bool flag => !flag,
                    _ => false
                };
                var compatible = saved.ValueKind == JsonValueKind.String && live is string ||
                    saved.ValueKind is JsonValueKind.True or JsonValueKind.False && live is bool;
                var status = !comparable ? "SNAPSHOT UNKNOWN" : !fresh ? "LIVE UNAVAILABLE OR STALE" :
                    !compatible ? "INCOMPATIBLE" : match ? "MATCH" : "DIFFERENT";
                comparisons.Add(new SnapshotComparison(channel.Channel, field, status, saved,
                    fresh && compatible ? live : null, fresh ? at : null));
            }
        }
        return comparisons;
    }

    private static bool TryBoolean(IReadOnlyDictionary<string, JsonElement> fields, string path, out bool value)
    {
        value = false;
        if (!fields.TryGetValue(path, out var item) || item.ValueKind is not (JsonValueKind.True or JsonValueKind.False))
            return false;
        value = item.GetBoolean();
        return true;
    }

    private static bool TryPath(JsonElement root, string path, out JsonElement value)
    {
        value = root;
        foreach (var part in path.Split('.'))
            if (value.ValueKind != JsonValueKind.Object || !value.TryGetProperty(part, out value)) return false;
        return true;
    }
    private static bool Object(JsonElement root, string name, out JsonElement value) =>
        TryPath(root, name, out value) && value.ValueKind == JsonValueKind.Object;
    private static string? Text(JsonElement root, string name) =>
        TryPath(root, name, out var item) && item.ValueKind == JsonValueKind.String ? item.GetString() : null;
    private static int? Integer(JsonElement root, string name) =>
        TryPath(root, name, out var item) && item.ValueKind == JsonValueKind.Number && item.TryGetInt32(out var number) ? number : null;
    private static void RejectDuplicates(JsonElement node)
    {
        if (node.ValueKind == JsonValueKind.Object)
        {
            var names = new HashSet<string>(StringComparer.Ordinal);
            foreach (var property in node.EnumerateObject())
            {
                if (!names.Add(property.Name)) throw new ArgumentException("Snapshot contains duplicate field names.");
                RejectDuplicates(property.Value);
            }
        }
        else if (node.ValueKind == JsonValueKind.Array)
            foreach (var item in node.EnumerateArray()) RejectDuplicates(item);
    }
}
