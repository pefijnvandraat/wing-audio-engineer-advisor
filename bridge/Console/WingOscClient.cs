using System.Globalization;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Text.RegularExpressions;

namespace WingAudioEngineerBridge.Console;

public sealed record WingIdentity(
    string IpAddress,
    string Name,
    string Model,
    string Serial,
    string Firmware);

public sealed record ReadOnlyChannelSnapshot(
    int Channel,
    string Name,
    float FaderDb,
    bool Muted,
    DateTimeOffset RetrievedAt,
    string Source,
    string Verification,
    DateTimeOffset? NameRetrievedAt = null,
    DateTimeOffset? FaderRetrievedAt = null,
    DateTimeOffset? MuteRetrievedAt = null,
    int? EffectiveMute = null);

public sealed record TimedConsoleValue<T>(T Value, DateTimeOffset RetrievedAt);
public sealed record ReadOnlyChannelDump(int Channel, IReadOnlyDictionary<string, WingNodeValue> Fields,
    DateTimeOffset RetrievedAt, string Source, string Verification);
public sealed record ReadOnlyChannelProcessing(
    int Channel,
    TimedConsoleValue<string> InputGroup,
    TimedConsoleValue<int> InputIndex,
    TimedConsoleValue<bool> EqEnabled,
    TimedConsoleValue<string> EqModel,
    TimedConsoleValue<bool> DynamicsEnabled,
    TimedConsoleValue<string> DynamicsModel,
    string Source,
    string Verification,
    TimedConsoleValue<bool>? LowCutEnabled = null,
    TimedConsoleValue<float>? LowCutFrequencyHz = null);

public class WingOscClient
{
    private const int DiscoveryPort = 2222;
    private const int OscPort = 2223;
    private const int MaximumResponseBytes = 32768;
    private static readonly Regex FirmwarePattern = new(
        @"\A(?<major>\d+)\.(?<minor>\d+)\.(?<patch>\d+)(?:-(?<build>\d+)|-b)?\z",
        RegexOptions.CultureInvariant | RegexOptions.Compiled);
    private static readonly Regex ReleaseFirmwarePattern = new(
        @"\A3\.(?<minor>\d+)-\d+-g[0-9a-f]{7,40}:release\z",
        RegexOptions.CultureInvariant | RegexOptions.Compiled);

    private readonly TimeSpan _timeout;
    private readonly SemaphoreSlim _paceGate = new(1, 1);
    private long _lastQueryTimestamp;

    public WingOscClient(TimeSpan timeout)
    {
        if (timeout <= TimeSpan.Zero || timeout > TimeSpan.FromSeconds(10))
        {
            throw new ArgumentOutOfRangeException(nameof(timeout));
        }

        _timeout = timeout;
    }

    public virtual async Task<WingIdentity> DiscoverAsync(IPAddress address, CancellationToken cancellationToken)
    {
        if (address.AddressFamily != AddressFamily.InterNetwork || IPAddress.IsLoopback(address))
        {
            throw new ArgumentException("A non-loopback IPv4 console address is required.", nameof(address));
        }

        using var udp = new UdpClient(AddressFamily.InterNetwork);
        udp.Connect(address, DiscoveryPort);
        var request = Encoding.ASCII.GetBytes("WING?");
        await udp.SendAsync(request, cancellationToken);

        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        timeout.CancelAfter(_timeout);
        UdpReceiveResult response;
        try
        {
            response = await udp.ReceiveAsync(timeout.Token);
        }
        catch (OperationCanceledException) when (!cancellationToken.IsCancellationRequested)
        {
            throw new SocketException((int)SocketError.TimedOut);
        }

        if (response.Buffer.Length > 1024)
        {
            throw new InvalidDataException("Discovery response exceeds the allowed size.");
        }

        var text = Encoding.ASCII.GetString(response.Buffer);
        var fields = text.Split(',', 6, StringSplitOptions.None);
        if (fields.Length != 6 || fields[0] != "WING")
        {
            throw new InvalidDataException("Discovery response does not match the documented WING format.");
        }

        if (!IPAddress.TryParse(fields[1], out var reportedIp) || !reportedIp.Equals(address))
        {
            throw new InvalidDataException("Discovery response IP does not match the configured console.");
        }

        return new WingIdentity(fields[1], fields[2], fields[3], fields[4], fields[5].TrimEnd('\0'));
    }

    public async Task<ReadOnlyChannelSnapshot> ReadChannelAsync(
        IPAddress address,
        int channel,
        CancellationToken cancellationToken)
    {
        if (channel is < 1 or > 40)
        {
            throw new ArgumentOutOfRangeException(nameof(channel));
        }

        var identity = await DiscoverAsync(address, cancellationToken);
        return await ReadChannelAsync(address, identity, channel, cancellationToken);
    }

    public async Task<ReadOnlyChannelSnapshot> ReadChannelAsync(
        IPAddress address, WingIdentity identity, int channel, CancellationToken cancellationToken)
    {
        if (channel is < 1 or > 40) throw new ArgumentOutOfRangeException(nameof(channel));
        if (!IPAddress.TryParse(identity.IpAddress, out var identityAddress) || !identityAddress.Equals(address))
            throw new InvalidDataException("Checked console identity does not match the requested address.");
        if (!IsFirmwareDocumented(identity.Firmware))
        {
            throw new NotSupportedException(
                $"Firmware '{identity.Firmware}' is outside the inspected protocol documents' compatibility ranges.");
        }

        var prefix = $"/ch/{channel}/";
        var name = await QueryStringAsync(address, prefix + "$name", cancellationToken);
        var nameAt = DateTimeOffset.UtcNow;
        var fader = await QueryEffectiveFaderAsync(address, prefix + "$fdr", cancellationToken);
        var faderAt = DateTimeOffset.UtcNow;
        var mute = await QueryEffectiveMuteAsync(address, prefix + "$mute", cancellationToken);
        var muteAt = DateTimeOffset.UtcNow;

        return new ReadOnlyChannelSnapshot(
            channel,
            name,
            fader,
            mute != 0,
            muteAt,
            "WING OSC read query",
            "DOCUMENTED RESPONSE; HARDWARE UNVERIFIED",
            nameAt, faderAt, muteAt, mute);
    }

    public async Task ReadCycleAsync(IPAddress address, IReadOnlyList<int> channels,
        Action<ReadOnlyChannelSnapshot> onObservation, CancellationToken cancellationToken)
    {
        var identity = await DiscoverAsync(address, cancellationToken);
        if (!IsFirmwareDocumented(identity.Firmware))
            throw new NotSupportedException($"Firmware '{identity.Firmware}' is outside the inspected protocol documents' compatibility ranges.");
        foreach (var channel in channels)
            onObservation(await ReadChannelAsync(address, identity, channel, cancellationToken));
    }

    public async Task ReadMonitoringCycleAsync(IPAddress address, IReadOnlyList<int> channels,
        Action<ReadOnlyChannelSnapshot> onObservation, Action<ReadOnlyChannelProcessing> onProcessing,
        CancellationToken cancellationToken) =>
        await ReadPrioritizedMonitoringPassAsync(address, channels, channels, onObservation, onProcessing, cancellationToken);

    public async Task ReadPrioritizedMonitoringPassAsync(IPAddress address, IReadOnlyList<int> channels,
        IReadOnlyList<int> processingChannels, Action<ReadOnlyChannelSnapshot> onObservation,
        Action<ReadOnlyChannelProcessing> onProcessing, CancellationToken cancellationToken,
        Action<ReadOnlyChannelDump>? onDump = null, Action<int, string>? onDumpFallback = null)
    {
        if (channels.Count is < 1 or > 40 || channels.Any(channel => channel is < 1 or > 40) ||
            channels.Distinct().Count() != channels.Count ||
            processingChannels.Count < 1 || processingChannels.Any(channel => !channels.Contains(channel)) ||
            processingChannels.Distinct().Count() != processingChannels.Count)
            throw new ArgumentException("Select distinct channels and a nonempty processing subset.");
        var identity = await DiscoverAsync(address, cancellationToken);
        if (!IsFirmwareDocumented(identity.Firmware))
            throw new NotSupportedException($"Firmware '{identity.Firmware}' is outside the inspected protocol documents' compatibility ranges.");
        foreach (var channel in channels)
            onObservation(await ReadChannelAsync(address, identity, channel, cancellationToken));
        var fallback = false;
        foreach (var channel in processingChannels)
        {
            if (!fallback && onDump is not null)
            {
                ReadOnlyChannelDump? dump = null;
                ReadOnlyChannelProcessing? processing = null;
                try
                {
                    dump = await ReadChannelDumpAsync(address, identity, channel, cancellationToken);
                    processing = ProcessingFromDump(dump);
                }
                catch (Exception exception) when (exception is InvalidDataException or SocketException)
                {
                    fallback = true;
                }
                if (dump is not null && processing is not null)
                {
                    onDump(dump);
                    onProcessing(processing);
                    continue;
                }
            }
            if (fallback)
                onDumpFallback?.Invoke(channel, "Channel node read failed or was incomplete; using individual documented reads for this pass.");
            onProcessing(await ReadProcessingAsync(address, identity, channel, cancellationToken));
        }
    }

    private static ReadOnlyChannelProcessing ProcessingFromDump(ReadOnlyChannelDump dump)
    {
        var fields = dump.Fields;
        WingNodeValue Field(string key) => fields.TryGetValue(key, out var value)
            ? value : throw new InvalidDataException("Channel node response is missing a required field.");
        string Text(string key) => Field(key).Text is { Length: > 0 } text
            ? text : throw new InvalidDataException("Channel node response has an empty required field.");
        int Integer(string key)
        {
            var value = Field(key);
            return !value.Quoted && int.TryParse(value.Text, NumberStyles.AllowLeadingSign,
                CultureInfo.InvariantCulture, out var number)
                ? number : throw new InvalidDataException("Channel node response contains an invalid integer.");
        }
        bool Switch(string key) => Integer(key) switch
        {
            0 => false, 1 => true,
            _ => throw new InvalidDataException("Channel node response contains an invalid switch.")
        };
        var index = Integer("in.conn.in");
        if (index is < 1 or > 64) throw new InvalidDataException("Channel input connection index is outside the documented range.");
        if (!WingNodeDump.TryNumber(Field("flt.lcf"), out var frequency) ||
            !double.IsFinite(frequency) || frequency is < 20 or > 2000)
            throw new InvalidDataException("Channel low-cut frequency is outside the documented range.");
        var at = dump.RetrievedAt;
        return new ReadOnlyChannelProcessing(dump.Channel, new(Text("in.conn.grp"), at), new(index, at),
            new(Switch("eq.on"), at), new(Text("eq.mdl"), at), new(Switch("dyn.on"), at),
            new(Text("dyn.mdl"), at), dump.Source, dump.Verification,
            new(Switch("flt.lc"), at), new((float)frequency, at));
    }

    public async Task<ReadOnlyChannelProcessing> ReadProcessingAsync(
        IPAddress address, WingIdentity identity, int channel, CancellationToken cancellationToken)
    {
        if (channel is < 1 or > 40) throw new ArgumentOutOfRangeException(nameof(channel));
        if (!IPAddress.TryParse(identity.IpAddress, out var identityAddress) || !identityAddress.Equals(address))
            throw new InvalidDataException("Checked console identity does not match the requested address.");
        if (!IsFirmwareDocumented(identity.Firmware))
            throw new NotSupportedException($"Firmware '{identity.Firmware}' is outside the inspected protocol documents' compatibility ranges.");

        var prefix = $"/ch/{channel}/";
        var inputGroup = await QueryEnumAsync(address, prefix + "in/conn/grp", cancellationToken);
        var groupAt = DateTimeOffset.UtcNow;
        var index = await QueryIntegerAsync(address, prefix + "in/conn/in", cancellationToken);
        var indexAt = DateTimeOffset.UtcNow;
        if (index is < 1 or > 64)
            throw new InvalidDataException("The channel input connection index must be an integer from 1 to 64.");
        var eqEnabled = await QueryBooleanAsync(address, prefix + "eq/on", cancellationToken);
        var eqAt = DateTimeOffset.UtcNow;
        var eqModel = await QueryEnumAsync(address, prefix + "eq/mdl", cancellationToken);
        var eqModelAt = DateTimeOffset.UtcNow;
        var dynamicsEnabled = await QueryBooleanAsync(address, prefix + "dyn/on", cancellationToken);
        var dynamicsAt = DateTimeOffset.UtcNow;
        var dynamicsModel = await QueryEnumAsync(address, prefix + "dyn/mdl", cancellationToken);
        var dynamicsModelAt = DateTimeOffset.UtcNow;
        var lowCutEnabled = await QueryBooleanAsync(address, prefix + "flt/lc", cancellationToken);
        var lowCutAt = DateTimeOffset.UtcNow;
        var lowCutFrequency = await QueryFloatAsync(address, prefix + "flt/lcf", cancellationToken);
        var lowCutFrequencyAt = DateTimeOffset.UtcNow;
        if (lowCutFrequency is < 20 or > 2000)
            throw new InvalidDataException("The channel low-cut frequency must be between 20 and 2000 Hz.");

        return new ReadOnlyChannelProcessing(channel, new(inputGroup, groupAt), new(index, indexAt),
            new(eqEnabled, eqAt), new(eqModel, eqModelAt), new(dynamicsEnabled, dynamicsAt),
            new(dynamicsModel, dynamicsModelAt), "WING OSC read query", "DOCUMENTED RESPONSE; HARDWARE UNVERIFIED",
            new(lowCutEnabled, lowCutAt), new(lowCutFrequency, lowCutFrequencyAt));
    }

    public async Task<ReadOnlyChannelDump> ReadChannelDumpAsync(
        IPAddress address, WingIdentity identity, int channel, CancellationToken cancellationToken)
    {
        if (channel is < 1 or > 40) throw new ArgumentOutOfRangeException(nameof(channel));
        if (!IPAddress.TryParse(identity.IpAddress, out var identityAddress) || !identityAddress.Equals(address))
            throw new InvalidDataException("Checked console identity does not match the requested address.");
        if (!IsFirmwareDocumented(identity.Firmware))
            throw new NotSupportedException($"Firmware '{identity.Firmware}' is outside the inspected protocol documents' compatibility ranges.");

        await _paceGate.WaitAsync(cancellationToken);
        try
        {
            if (_lastQueryTimestamp != 0)
            {
                var elapsed = System.Diagnostics.Stopwatch.GetElapsedTime(_lastQueryTimestamp);
                var remaining = TimeSpan.FromMilliseconds(50) - elapsed;
                if (remaining > TimeSpan.Zero) await Task.Delay(remaining, cancellationToken);
            }
            _lastQueryTimestamp = System.Diagnostics.Stopwatch.GetTimestamp();
            var message = await QueryChannelDumpAsync(address, channel, cancellationToken);
            if (message.Address != $"/ch/{channel}" || message.Arguments.Count != 1 ||
                message.Arguments[0] is not string data)
                throw new InvalidDataException("Channel node response has the wrong address or type.");
            return new ReadOnlyChannelDump(channel, WingNodeDump.Parse(data), DateTimeOffset.UtcNow,
                "WING OSC fixed channel node read", "DOCUMENTED FORMAT; HARDWARE UNVERIFIED");
        }
        finally { _paceGate.Release(); }
    }

    public static bool IsFirmwareDocumented(string firmware)
    {
        if (string.IsNullOrEmpty(firmware)) return false;
        var release = ReleaseFirmwarePattern.Match(firmware);
        if (release.Success)
            return int.TryParse(release.Groups["minor"].Value, NumberStyles.None, CultureInfo.InvariantCulture, out var releaseMinor)
                && releaseMinor >= 1;

        var match = FirmwarePattern.Match(firmware);
        if (!match.Success ||
            !int.TryParse(match.Groups["major"].Value, NumberStyles.None, CultureInfo.InvariantCulture, out var major) ||
            major != 3 ||
            !int.TryParse(match.Groups["minor"].Value, NumberStyles.None, CultureInfo.InvariantCulture, out var minor) ||
            !int.TryParse(match.Groups["patch"].Value, NumberStyles.None, CultureInfo.InvariantCulture, out var patch))
        {
            return false;
        }

        if (match.Groups["build"].Success &&
            !int.TryParse(match.Groups["build"].Value, NumberStyles.None, CultureInfo.InvariantCulture, out _))
            return false;
        var build = match.Groups["build"].Success
            ? int.Parse(match.Groups["build"].Value, CultureInfo.InvariantCulture) : 0;
        var version = new Version(major, minor, patch, build);
        return version >= new Version(3, 0, 6, 27);
    }

    public static bool IsPrivateIPv4(IPAddress address)
    {
        if (address.AddressFamily != AddressFamily.InterNetwork || IPAddress.IsLoopback(address))
        {
            return false;
        }

        var bytes = address.GetAddressBytes();
        return bytes[0] == 10 ||
            (bytes[0] == 172 && bytes[1] is >= 16 and <= 31) ||
            (bytes[0] == 192 && bytes[1] == 168) ||
            (bytes[0] == 169 && bytes[1] == 254);
    }

    private async Task<string> QueryStringAsync(IPAddress address, string path, CancellationToken cancellationToken)
    {
        var message = await PacedQueryAsync(address, path, cancellationToken);
        return message.Arguments.OfType<string>().LastOrDefault()
            ?? throw new InvalidDataException($"WING query '{path}' returned no string value.");
    }

    private async Task<float> QueryEffectiveFaderAsync(IPAddress address, string path, CancellationToken cancellationToken)
    {
        var message = await PacedQueryAsync(address, path, cancellationToken);
        var args = message.Arguments;
        var value = args.Count == 1 && args[0] is float single ? single :
            args.Count == 3 && args[0] is string && args[1] is float normalized && float.IsFinite(normalized) && args[2] is float actual
                ? actual : float.NaN;
        if (!float.IsFinite(value) || value is < -144 or > 10)
            throw new InvalidDataException($"WING query '{path}' returned an invalid effective fader.");
        return value;
    }

    private async Task<int> QueryEffectiveMuteAsync(IPAddress address, string path, CancellationToken cancellationToken)
    {
        var message = await PacedQueryAsync(address, path, cancellationToken);
        var args = message.Arguments;
        var value = args.Count == 1 && args[0] is int single ? single :
            args.Count == 3 && args[0] is string && args[1] is float normalized && float.IsFinite(normalized) && args[2] is int actual
                ? actual : -1;
        if (value is < 0 or > 2)
            throw new InvalidDataException($"WING query '{path}' returned an invalid effective mute.");
        return value;
    }

    private async Task<bool> QueryBooleanAsync(IPAddress address, string path, CancellationToken cancellationToken)
    {
        var value = await QueryIntegerAsync(address, path, cancellationToken);
        if (value is not (0 or 1))
            throw new InvalidDataException($"WING query '{path}' returned a switch value other than 0 or 1.");
        return value == 1;
    }

    private async Task<string> QueryEnumAsync(IPAddress address, string path, CancellationToken cancellationToken)
    {
        var message = await PacedQueryAsync(address, path, cancellationToken);
        if (message.Arguments.Count != 1 || message.Arguments[0] is not string { Length: > 0 } value)
            throw new InvalidDataException($"WING query '{path}' returned no string value.");
        return value;
    }

    private async Task<int> QueryIntegerAsync(IPAddress address, string path, CancellationToken cancellationToken)
    {
        var message = await PacedQueryAsync(address, path, cancellationToken);
        if (message.Arguments.Count != 3 || message.Arguments[0] is not string ||
            message.Arguments[1] is not float raw || !float.IsFinite(raw) ||
            message.Arguments[2] is not int value)
            throw new InvalidDataException($"WING query '{path}' did not return the documented string/float/integer response.");
        return value;
    }

    private async Task<float> QueryFloatAsync(IPAddress address, string path, CancellationToken cancellationToken)
    {
        var message = await PacedQueryAsync(address, path, cancellationToken);
        if (message.Arguments.Count != 3 || message.Arguments[0] is not string ||
            message.Arguments[1] is not float raw || !float.IsFinite(raw) ||
            message.Arguments[2] is not float value || !float.IsFinite(value))
            throw new InvalidDataException($"WING query '{path}' did not return the documented string/float/float response.");
        return value;
    }

    private async Task<OscMessage> PacedQueryAsync(IPAddress address, string path, CancellationToken cancellationToken)
    {
        await _paceGate.WaitAsync(cancellationToken);
        try
        {
            if (_lastQueryTimestamp != 0)
            {
                var elapsed = System.Diagnostics.Stopwatch.GetElapsedTime(_lastQueryTimestamp);
                var remaining = TimeSpan.FromMilliseconds(50) - elapsed;
                if (remaining > TimeSpan.Zero) await Task.Delay(remaining, cancellationToken);
            }
            _lastQueryTimestamp = System.Diagnostics.Stopwatch.GetTimestamp();
            return await QueryAsync(address, path, cancellationToken);
        }
        finally { _paceGate.Release(); }
    }

    protected virtual async Task<OscMessage> QueryAsync(
        IPAddress address,
        string path,
        CancellationToken cancellationToken)
    {
        var packet = OscMessageCodec.CreateReadQuery(path);
        using var udp = new UdpClient(AddressFamily.InterNetwork);
        udp.Connect(address, OscPort);
        await udp.SendAsync(packet, cancellationToken);

        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        timeout.CancelAfter(_timeout);
        UdpReceiveResult response;
        try
        {
            response = await udp.ReceiveAsync(timeout.Token);
        }
        catch (OperationCanceledException) when (!cancellationToken.IsCancellationRequested)
        {
            throw new SocketException((int)SocketError.TimedOut);
        }

        if (response.Buffer.Length > MaximumResponseBytes)
        {
            throw new InvalidDataException("OSC response exceeds the documented packet limit.");
        }

        var message = OscMessageCodec.Parse(response.Buffer);
        if (!StringComparer.Ordinal.Equals(message.Address, path))
        {
            throw new InvalidDataException(
                $"Expected OSC response '{path}', received '{message.Address}'.");
        }

        return message;
    }

    protected virtual async Task<OscMessage> QueryChannelDumpAsync(
        IPAddress address, int channel, CancellationToken cancellationToken)
    {
        var packet = OscMessageCodec.CreateChannelDumpQuery(channel);
        using var udp = new UdpClient(AddressFamily.InterNetwork);
        udp.Connect(address, OscPort);
        await udp.SendAsync(packet, cancellationToken);
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        timeout.CancelAfter(_timeout);
        UdpReceiveResult response;
        try { response = await udp.ReceiveAsync(timeout.Token); }
        catch (OperationCanceledException) when (!cancellationToken.IsCancellationRequested)
        {
            throw new SocketException((int)SocketError.TimedOut);
        }
        if (response.Buffer.Length > MaximumResponseBytes)
            throw new InvalidDataException("OSC response exceeds the documented packet limit.");
        return OscMessageCodec.Parse(response.Buffer);
    }
}
