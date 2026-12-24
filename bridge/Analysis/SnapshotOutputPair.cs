using System.Text.Json;

namespace WingAudioEngineerBridge.Analysis;

public sealed record SnapshotSendFlags(int Channel, bool? Foh, bool? Stream);
public sealed record SnapshotOutputPair(string Foh, string Stream, int Evaluated, int BothEnabled,
    IReadOnlyList<SnapshotSendFlags> Channels, string Notice);

public static class SnapshotOutputPairs
{
    public static SnapshotOutputPair? Compare(SnapshotSummary? snapshot, string? foh, string? stream)
    {
        if (foh is null && stream is null) return null;
        if (snapshot is null || foh is null || stream is null)
            throw new ArgumentException("Both saved outputs and an imported snapshot are required.");
        var data = snapshot.RawDocument.GetProperty("ae_data");
        var left = ParseOutput(data, foh);
        var right = ParseOutput(data, stream);
        var channels = new List<SnapshotSendFlags>();
        foreach (var channel in data.GetProperty("ch").EnumerateObject())
        {
            if (!int.TryParse(channel.Name, out var number)) continue;
            channels.Add(new SnapshotSendFlags(number, Flag(channel.Value, left), Flag(channel.Value, right)));
        }
        channels.Sort((a, b) => a.Channel.CompareTo(b.Channel));
        return new SnapshotOutputPair(foh, stream,
            channels.Count(item => item.Foh.HasValue && item.Stream.HasValue),
            channels.Count(item => item.Foh == true && item.Stream == true), channels,
            "Saved send flags only, not a complete or current signal path. Missing or unknown switches are excluded." +
            (foh == stream ? " Both selections are the same output, not independent feeds." : ""));
    }

    private static (string Kind, string Number) ParseOutput(JsonElement data, string value)
    {
        var parts = value.Split('.');
        if (parts.Length != 2 || parts[0] is not ("main" or "bus") ||
            !int.TryParse(parts[1], out var number) || number < 1 ||
            number > (parts[0] == "main" ? 4 : 16) ||
            parts[1] != number.ToString(System.Globalization.CultureInfo.InvariantCulture) ||
            !data.TryGetProperty(parts[0], out var outputs) || outputs.ValueKind != JsonValueKind.Object ||
            !outputs.TryGetProperty(parts[1], out var output) || output.ValueKind != JsonValueKind.Object)
            throw new ArgumentException("Selected saved output is unavailable or invalid.");
        return (parts[0], parts[1]);
    }

    private static bool? Flag(JsonElement channel, (string Kind, string Number) output)
    {
        var group = output.Kind == "main" ? "main" : "send";
        if (channel.ValueKind != JsonValueKind.Object || !channel.TryGetProperty(group, out var sends) ||
            sends.ValueKind != JsonValueKind.Object || !sends.TryGetProperty(output.Number, out var send) ||
            send.ValueKind != JsonValueKind.Object || !send.TryGetProperty("on", out var value)) return null;
        return value.ValueKind switch
        {
            JsonValueKind.True => true,
            JsonValueKind.False => false,
            _ => null
        };
    }
}
