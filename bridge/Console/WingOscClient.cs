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
    DateTimeOffset? MuteRetrievedAt = null);

public class WingOscClient
{
    private const int DiscoveryPort = 2222;
    private const int OscPort = 2223;
    private const int MaximumResponseBytes = 32768;
    private static readonly Regex FirmwarePattern = new(
        @"(?<!\d)(?<major>\d+)\.(?<minor>\d+)\.(?<patch>\d+)(?:[-.](?<build>\d+))?",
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
        var fader = await QueryNumberAsync(address, prefix + "$fdr", cancellationToken);
        var faderAt = DateTimeOffset.UtcNow;
        var mute = await QueryNumberAsync(address, prefix + "$mute", cancellationToken);
        var muteAt = DateTimeOffset.UtcNow;

        return new ReadOnlyChannelSnapshot(
            channel,
            name,
            fader,
            mute != 0,
            muteAt,
            "WING OSC read query",
            "DOCUMENTED RESPONSE; HARDWARE UNVERIFIED",
            nameAt, faderAt, muteAt);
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

    public static bool IsFirmwareDocumented(string firmware)
    {
        var match = FirmwarePattern.Match(firmware);
        if (!match.Success ||
            !int.TryParse(match.Groups["major"].Value, NumberStyles.None, CultureInfo.InvariantCulture, out var major) ||
            !int.TryParse(match.Groups["minor"].Value, NumberStyles.None, CultureInfo.InvariantCulture, out var minor) ||
            !int.TryParse(match.Groups["patch"].Value, NumberStyles.None, CultureInfo.InvariantCulture, out var patch))
        {
            return false;
        }

        var build = match.Groups["build"].Success &&
            int.TryParse(match.Groups["build"].Value, NumberStyles.None, CultureInfo.InvariantCulture, out var parsedBuild)
                ? parsedBuild
                : 0;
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

    private async Task<float> QueryNumberAsync(IPAddress address, string path, CancellationToken cancellationToken)
    {
        var message = await PacedQueryAsync(address, path, cancellationToken);
        var value = message.Arguments
            .Select(argument => argument switch
            {
                float number => (float?)number,
                int integer => integer,
                _ => null
            })
            .LastOrDefault(number => number.HasValue);

        if (!value.HasValue || !float.IsFinite(value.Value))
        {
            throw new InvalidDataException($"WING query '{path}' returned no finite numeric value.");
        }

        return value.Value;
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
}
