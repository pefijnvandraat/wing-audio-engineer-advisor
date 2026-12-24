using System.Globalization;
using System.Text;
using WingAudioEngineerBridge.Audio;

namespace WingAudioEngineerBridge.Analysis;

public static class CsvReport
{
    public static string Create(DateTimeOffset generatedAt, AudioCaptureState audio,
        AudioMappingConfiguration mapping, IReadOnlyList<ConsoleObservation> observations,
        IReadOnlyList<ConsoleProcessingObservation> processing, IReadOnlyList<ConsoleChange> changes,
        IReadOnlyList<AudioHistoryEntry> history, IReadOnlyList<TrackedAdvice>? trackedAdvice = null,
        IReadOnlyList<AudioChangeComparison>? comparisons = null, SnapshotSummary? snapshot = null,
        IReadOnlyList<SnapshotComparison>? snapshotComparisons = null, SnapshotOutputPair? selectedPair = null)
    {
        var csv = new StringBuilder();
        csv.AppendLine("section,observed_at,source,channel,parameter,value,unit,notes");
        Row(csv, "report", generatedAt, "local application", "", "notice",
            "Observations only; verify mappings and hardware. No raw audio or simulated data is included.", "", "");
        Row(csv, "audio", generatedAt, "ASIO capture status", "", "freshness",
            audio.IsFreshAt(generatedAt) ? "CURRENT" : "UNAVAILABLE OR STALE", "",
            "Current levels are included only while capture is fresh.");
        Row(csv, "mapping", null, "user-declared", "", "driver", mapping.DeviceName, "", "Unverified.");
        if (audio.IsFreshAt(generatedAt))
        {
            Row(csv, "audio", audio.UpdatedAt, "ASIO capture", "", "driver", audio.DeviceName ?? "UNKNOWN", "", "Hardware unverified.");
            NumberRow(csv, "audio", audio.UpdatedAt, "ASIO capture", "", "sample rate", audio.SampleRate, "Hz", "");
            NumberRow(csv, "audio", audio.UpdatedAt, "ASIO capture", "", "buffer frames", audio.BufferFrames, "frames", "");
            NumberRow(csv, "audio", audio.UpdatedAt, "ASIO capture", "", "overruns", audio.Overruns, "count", "");
            for (var index = 0; index < audio.Measurements.Count; index++)
            {
                var input = (index + 1).ToString(CultureInfo.InvariantCulture);
                var measurement = audio.Measurements[index];
                NumberRow(csv, "audio", audio.UpdatedAt, "ASIO input samples", input, "peak", measurement.PeakDbfs, "dBFS", "Latest captured buffer.");
                NumberRow(csv, "audio", audio.UpdatedAt, "ASIO input samples", input, "RMS", measurement.RmsDbfs, "dBFS", "Latest captured buffer.");
            }
            foreach (var advice in audio.Advice.Where(item => item.ObservedAt <= generatedAt &&
                generatedAt - item.ObservedAt <= TimeSpan.FromSeconds(2)))
                Row(csv, "advice", advice.ObservedAt, advice.Source, advice.Input.ToString(CultureInfo.InvariantCulture),
                    advice.Severity, advice.Message, "", "Interpretation, not a confirmed diagnosis.");
        }
        foreach (var item in mapping.Mappings)
        {
            var input = item.Input.ToString(CultureInfo.InvariantCulture);
            Row(csv, "mapping", null, "user-declared", input, "role", item.Role, "", "Unverified.");
            Row(csv, "mapping", null, "user-declared", input, "instrument", item.InstrumentRole ?? "UNKNOWN", "", "Unverified.");
            Row(csv, "mapping", null, "user-declared", input, "tap point", item.TapPoint, "", "Unverified.");
            if (item.ConsoleChannel.HasValue)
                NumberRow(csv, "mapping", null, "user-declared", input, "WING channel", item.ConsoleChannel.Value, "", "Unverified.");
        }
        foreach (var observation in observations)
        {
            var item = observation.Snapshot;
            var channel = item.Channel.ToString(CultureInfo.InvariantCulture);
            var note = $"Console {observation.IpAddress}; historical reading, hardware unverified; may be stale.";
            Row(csv, "console", item.NameRetrievedAt ?? item.RetrievedAt, item.Source, channel, "effective name", item.Name, "", note);
            NumberRow(csv, "console", item.FaderRetrievedAt ?? item.RetrievedAt, item.Source, channel, "effective fader", item.FaderDb, "dB", note);
            Row(csv, "console", item.MuteRetrievedAt ?? item.RetrievedAt, item.Source, channel, "effective mute", item.Muted.ToString(), "", note);
            if (item.EffectiveMute.HasValue)
                NumberRow(csv, "console", item.MuteRetrievedAt ?? item.RetrievedAt, item.Source, channel, "effective mute code", item.EffectiveMute.Value, "", note);
        }
        foreach (var observation in processing)
        {
            var item = observation.Snapshot;
            var channel = item.Channel.ToString(CultureInfo.InvariantCulture);
            var note = $"Console {observation.IpAddress}; hardware unverified; may be stale. Main input may not be selected.";
            Row(csv, "console", item.InputGroup.RetrievedAt, item.Source, channel, "main input group", item.InputGroup.Value, "", note);
            NumberRow(csv, "console", item.InputIndex.RetrievedAt, item.Source, channel, "main input index", item.InputIndex.Value, "", note);
            Row(csv, "console", item.EqEnabled.RetrievedAt, item.Source, channel, "EQ enabled", item.EqEnabled.Value.ToString(), "", note);
            Row(csv, "console", item.EqModel.RetrievedAt, item.Source, channel, "EQ model", item.EqModel.Value, "", note);
            Row(csv, "console", item.DynamicsEnabled.RetrievedAt, item.Source, channel, "dynamics enabled", item.DynamicsEnabled.Value.ToString(), "", note);
            Row(csv, "console", item.DynamicsModel.RetrievedAt, item.Source, channel, "dynamics model", item.DynamicsModel.Value, "", note);
            if (item.LowCutEnabled is { } lowCut)
                Row(csv, "console", lowCut.RetrievedAt, item.Source, channel, "low cut enabled", lowCut.Value.ToString(), "", note);
            if (item.LowCutFrequencyHz is { } frequency)
                NumberRow(csv, "console", frequency.RetrievedAt, item.Source, channel, "low cut frequency", frequency.Value, "Hz", note);
        }
        foreach (var change in changes)
            Row(csv, "console change", change.ObservedAt, "read-only console query", change.Channel.ToString(CultureInfo.InvariantCulture),
                change.Field, change.After, "", $"Console {change.IpAddress}; previous value: {change.Before}; hardware unverified.");
        foreach (var item in trackedAdvice ?? Array.Empty<TrackedAdvice>())
            foreach (var transition in item.Transitions)
                Row(csv, "advice history", transition.At, item.Source, item.Input.ToString(CultureInfo.InvariantCulture),
                    item.Kind, transition.Status, "", $"{transition.Reason}; last observation: {item.Message}");
        if (snapshot is not null)
        {
            Row(csv, "snapshot", snapshot.ImportedAt, "offline imported snapshot", "", "USB mode",
                snapshot.UsbMode ?? "UNKNOWN", "", "Saved configuration only; not a current console reading.");
            NumberRow(csv, "snapshot", snapshot.ImportedAt, "offline imported snapshot", "", "assigned USB outputs",
                snapshot.AssignedUsbOutputs, "slots", $"Available slots: {snapshot.UsbOutputs.Count}; unknown: {snapshot.UnknownUsbOutputs}.");
            foreach (var item in snapshot.Channels)
                foreach (var field in item.Fields)
                    Row(csv, "snapshot", snapshot.ImportedAt, "offline imported snapshot",
                        item.Channel.ToString(CultureInfo.InvariantCulture), field.Key, field.Value.ToString(), "",
                        field.Value.ValueKind == System.Text.Json.JsonValueKind.Null ? "Explicit null; not zero or absent." : "Saved value; not live.");
            foreach (var rootField in snapshot.RawDocument.EnumerateObject())
            {
                if (rootField.Name == "ae_data" && rootField.Value.ValueKind == System.Text.Json.JsonValueKind.Object)
                {
                    foreach (var section in rootField.Value.EnumerateObject())
                    {
                        if (section.Value.ValueKind == System.Text.Json.JsonValueKind.Object)
                            foreach (var entry in section.Value.EnumerateObject())
                                Row(csv, "snapshot raw item", snapshot.ImportedAt, "offline imported snapshot",
                                    entry.Name, section.Name, entry.Value.GetRawText(), "", "Uninterpreted saved JSON; not live.");
                        else
                            Row(csv, "snapshot raw section", snapshot.ImportedAt, "offline imported snapshot",
                                "", section.Name, section.Value.GetRawText(), "", "Uninterpreted saved JSON; not live.");
                    }
                }
                else
                    Row(csv, "snapshot raw metadata", snapshot.ImportedAt, "offline imported snapshot",
                        "", rootField.Name, rootField.Value.GetRawText(), "", "Uninterpreted saved JSON; not live.");
            }
        }
        foreach (var item in snapshotComparisons ?? Array.Empty<SnapshotComparison>())
            Row(csv, "snapshot comparison", item.LiveAt, "snapshot and read-only console",
                item.Channel.ToString(CultureInfo.InvariantCulture), item.Field, item.Status, "",
                "Only equivalent fresh monitored controls can be compared; effective readings are not saved controls; hardware unverified.");
        if (selectedPair is not null)
            foreach (var flags in selectedPair.Channels)
                Row(csv, "snapshot selected output pair", snapshot?.ImportedAt, "offline imported snapshot",
                    flags.Channel.ToString(CultureInfo.InvariantCulture), $"{selectedPair.Foh} / {selectedPair.Stream}",
                    $"{(flags.Foh.HasValue ? flags.Foh.Value.ToString() : "UNKNOWN")} / {(flags.Stream.HasValue ? flags.Stream.Value.ToString() : "UNKNOWN")}",
                    "", selectedPair.Notice);
        foreach (var comparison in comparisons ?? Array.Empty<AudioChangeComparison>())
        {
            var channel = comparison.Input?.ToString(CultureInfo.InvariantCulture) ?? "";
            Row(csv, "audio change comparison", comparison.Change.ObservedAt, "ASIO sampled buffers", channel,
                comparison.Change.Field, comparison.Status, "", comparison.Notice);
            if (comparison.RmsDifferenceDb.HasValue)
                NumberRow(csv, "audio change comparison", comparison.AfterAt, "ASIO sampled buffers", channel,
                    "RMS difference", comparison.RmsDifferenceDb, "dB", comparison.Notice);
        }
        foreach (var entry in history)
            foreach (var input in entry.Inputs)
            {
                var channel = input.Input.ToString(CultureInfo.InvariantCulture);
                const string note = "Individual captured buffer, sampled every 10 seconds; not continuous loudness.";
                NumberRow(csv, "audio history", entry.ObservedAt, "ASIO input samples", channel, "peak", input.PeakDbfs, "dBFS", note);
                NumberRow(csv, "audio history", entry.ObservedAt, "ASIO input samples", channel, "RMS", input.RmsDbfs, "dBFS", note);
            }
        return csv.ToString();
    }

    private static void NumberRow(StringBuilder csv, string section, DateTimeOffset? at, string source,
        string channel, string parameter, double? value, string unit, string note) =>
        Row(csv, section, at, source, channel, parameter,
            value.HasValue && double.IsFinite(value.Value) ? value.Value.ToString("R", CultureInfo.InvariantCulture) : "",
            unit, note, numericValue: true);

    private static void Row(StringBuilder csv, string section, DateTimeOffset? at, string source,
        string channel, string parameter, string value, string unit, string note, bool numericValue = false)
    {
        var cells = new[] { section, at?.ToUniversalTime().ToString("O", CultureInfo.InvariantCulture) ?? "",
            source, channel, parameter, value, unit, note };
        for (var index = 0; index < cells.Length; index++)
        {
            if (index > 0) csv.Append(',');
            csv.Append(Escape(cells[index], numericValue && index == 5));
        }
        csv.Append("\r\n");
    }

    private static string Escape(string value, bool numeric)
    {
        var afterSpaces = value.TrimStart(' ');
        if (!numeric && value.Length > 0 &&
            (afterSpaces.StartsWith('\t') || afterSpaces.StartsWith('\r') || afterSpaces.StartsWith('\n') ||
             value.TrimStart().StartsWith('=') ||
             value.TrimStart().StartsWith('+') || value.TrimStart().StartsWith('-') || value.TrimStart().StartsWith('@')))
            value = "'" + value;
        return "\"" + value.Replace("\"", "\"\"", StringComparison.Ordinal) + "\"";
    }
}
