using System.Buffers.Binary;
using System.Text;

namespace WingAudioEngineerBridge.Console;

public sealed record OscMessage(string Address, IReadOnlyList<object> Arguments);

public static class OscMessageCodec
{
    private static readonly UTF8Encoding StrictUtf8 = new(false, true);

    public static byte[] CreateReadQuery(string address)
    {
        if (!IsAllowedReadAddress(address))
        {
            throw new ArgumentException("Only documented read-only WING query addresses are allowed.", nameof(address));
        }

        return EncodeString(address);
    }

    public static byte[] CreateChannelDumpQuery(int channel)
    {
        if (channel is < 1 or > 40) throw new ArgumentOutOfRangeException(nameof(channel));
        return EncodeString($"/ch/{channel}")
            .Concat(EncodeString(",s")).Concat(EncodeString("*")).ToArray();
    }

    public static OscMessage Parse(ReadOnlySpan<byte> packet)
    {
        if (packet.Length == 0 || packet.Length % 4 != 0)
        {
            throw new InvalidDataException("OSC packet length must be a non-zero multiple of four bytes.");
        }

        var offset = 0;
        var address = ReadString(packet, ref offset);
        if (address.Length == 0 || address[0] != '/')
        {
            throw new InvalidDataException("OSC address is missing or malformed.");
        }

        if (offset >= packet.Length)
        {
            return new OscMessage(address, Array.Empty<object>());
        }

        var tags = ReadString(packet, ref offset);
        if (tags.Length == 0 || tags[0] != ',')
        {
            throw new InvalidDataException("OSC type tag string is malformed.");
        }

        var arguments = new List<object>(tags.Length - 1);
        foreach (var tag in tags.AsSpan(1))
        {
            switch (tag)
            {
                case 'i':
                    RequireBytes(packet, offset, sizeof(int));
                    arguments.Add(BinaryPrimitives.ReadInt32BigEndian(packet[offset..]));
                    offset += sizeof(int);
                    break;
                case 'f':
                    RequireBytes(packet, offset, sizeof(float));
                    var bits = BinaryPrimitives.ReadInt32BigEndian(packet[offset..]);
                    arguments.Add(BitConverter.Int32BitsToSingle(bits));
                    offset += sizeof(float);
                    break;
                case 's':
                    arguments.Add(ReadString(packet, ref offset));
                    break;
                case 'b':
                    RequireBytes(packet, offset, sizeof(int));
                    var length = BinaryPrimitives.ReadInt32BigEndian(packet[offset..]);
                    offset += sizeof(int);
                    if (length < 0 || length > packet.Length - offset)
                    {
                        throw new InvalidDataException("OSC blob length is invalid.");
                    }

                    arguments.Add(packet.Slice(offset, length).ToArray());
                    offset = Align4(offset + length);
                    if (offset > packet.Length)
                    {
                        throw new InvalidDataException("OSC blob padding is truncated.");
                    }

                    break;
                default:
                    throw new InvalidDataException($"Unsupported OSC type tag '{tag}'.");
            }
        }

        if (offset != packet.Length)
        {
            throw new InvalidDataException("OSC packet contains trailing or unparsed data.");
        }

        return new OscMessage(address, arguments);
    }

    private static bool IsAllowedReadAddress(string address)
    {
        if (address == "/?")
        {
            return true;
        }

        if (!address.StartsWith("/ch/", StringComparison.Ordinal))
        {
            return false;
        }

        var parts = address.Split('/');
        if (parts.Length < 4 ||
            !int.TryParse(parts[2], out var channel) ||
            channel is < 1 or > 40 ||
            parts[2] != channel.ToString(System.Globalization.CultureInfo.InvariantCulture))
        {
            return false;
        }

        return (parts.Length == 4 && parts[3] is ("$name" or "$fdr" or "$mute")) ||
            (parts.Length == 5 && parts[3] is ("eq" or "dyn") && parts[4] is ("on" or "mdl")) ||
            (parts.Length == 5 && parts[3] == "flt" && parts[4] is ("lc" or "lcf")) ||
            (parts.Length == 6 && parts[3] == "in" && parts[4] == "conn" && parts[5] is ("grp" or "in"));
    }

    private static byte[] EncodeString(string value)
    {
        var bytes = Encoding.ASCII.GetBytes(value);
        var paddedLength = Align4(bytes.Length + 1);
        var packet = new byte[paddedLength];
        bytes.CopyTo(packet, 0);
        return packet;
    }

    private static string ReadString(ReadOnlySpan<byte> packet, ref int offset)
    {
        if (offset >= packet.Length)
        {
            throw new InvalidDataException("OSC string is missing.");
        }

        var terminator = packet[offset..].IndexOf((byte)0);
        if (terminator < 0)
        {
            throw new InvalidDataException("OSC string is not null-terminated.");
        }

        string value;
        try
        {
            value = StrictUtf8.GetString(packet.Slice(offset, terminator));
        }
        catch (DecoderFallbackException exception)
        {
            throw new InvalidDataException("OSC string is not valid UTF-8.", exception);
        }

        offset = Align4(offset + terminator + 1);
        if (offset > packet.Length)
        {
            throw new InvalidDataException("OSC string padding is truncated.");
        }

        return value;
    }

    private static void RequireBytes(ReadOnlySpan<byte> packet, int offset, int count)
    {
        if (offset < 0 || count < 0 || offset > packet.Length - count)
        {
            throw new InvalidDataException("OSC argument is truncated.");
        }
    }

    private static int Align4(int value) => (value + 3) & ~3;
}
