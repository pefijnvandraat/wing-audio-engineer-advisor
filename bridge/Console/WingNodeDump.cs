using System.Globalization;

namespace WingAudioEngineerBridge.Console;

public sealed record WingNodeValue(string Raw, string Text, bool Quoted);

public static class WingNodeDump
{
    public static bool TryNumber(WingNodeValue value, out double result)
    {
        result = 0;
        if (value.Quoted) return false;
        if (value.Text == "-oo") { result = double.NegativeInfinity; return true; }
        var text = value.Text;
        var separator = text.IndexOf('k');
        if (separator >= 0)
        {
            if (separator == 0 || separator == text.Length - 1 ||
                text[(separator + 1)..].Any(character => !char.IsAsciiDigit(character)) ||
                !double.TryParse(text[..separator] + "." + text[(separator + 1)..],
                    NumberStyles.AllowDecimalPoint | NumberStyles.AllowLeadingSign, CultureInfo.InvariantCulture, out var kilo) ||
                !double.IsFinite(kilo * 1000)) return false;
            result = kilo * 1000;
            return true;
        }
        return double.TryParse(text, NumberStyles.AllowDecimalPoint | NumberStyles.AllowLeadingSign,
            CultureInfo.InvariantCulture, out result) && double.IsFinite(result);
    }

    public static IReadOnlyDictionary<string, WingNodeValue> Parse(string data)
    {
        if (string.IsNullOrEmpty(data) || data.Length > 32768)
            throw new InvalidDataException("Node data is empty or too large.");
        var result = new Dictionary<string, WingNodeValue>(StringComparer.Ordinal);
        var parent = new List<string>();
        foreach (var token in Split(data))
        {
            var equals = token.IndexOf('=');
            if (equals <= 0) throw new InvalidDataException("Node entry lacks a parameter name.");
            var key = token[..equals];
            var raw = token[(equals + 1)..];
            var ascend = key.TakeWhile(character => character == '.').Count();
            if (ascend > parent.Count) throw new InvalidDataException("Node entry ascends beyond its root.");
            var path = parent.Take(parent.Count - ascend).ToList();
            var suffix = key[ascend..].Split('.');
            if (suffix.Any(part => part.Length == 0 || part.Any(character =>
                    !char.IsAsciiLetterOrDigit(character) && character is not ('_' or '$' or '-'))))
                throw new InvalidDataException("Node entry has an invalid parameter path.");
            path.AddRange(suffix);
            var quoted = raw.Length > 0 && raw[0] is '\'' or '"';
            if (quoted && (raw.Length < 2 || raw[^1] != raw[0]))
                throw new InvalidDataException("Node entry has an unterminated quoted value.");
            var text = quoted ? raw[1..^1] : raw;
            if (quoted && text.Contains(raw[0]) ||
                !quoted && (text.Contains('"') || text.Contains('\'')))
                throw new InvalidDataException("Node entry has an ambiguous quoted value.");
            if (!result.TryAdd(string.Join('.', path), new WingNodeValue(raw, text, quoted)))
                throw new InvalidDataException("Node entry is duplicated.");
            parent = path.Take(path.Count - 1).ToList();
        }
        return result.Count > 0 ? result : throw new InvalidDataException("Node data contains no entries.");
    }

    private static IEnumerable<string> Split(string data)
    {
        var start = 0;
        var quote = '\0';
        for (var index = 0; index < data.Length; index++)
        {
            var character = data[index];
            if (quote != '\0')
            {
                if (character == '\\') throw new InvalidDataException("Escaped node values are not supported.");
                if (character == quote) quote = '\0';
            }
            else if (character is '\'' or '"') quote = character;
            else if (character == ',')
            {
                if (index == start) throw new InvalidDataException("Node contains an empty entry.");
                yield return data[start..index];
                start = index + 1;
            }
        }
        if (quote != '\0') throw new InvalidDataException("Node contains an unterminated quoted value.");
        if (start < data.Length) yield return data[start..];
    }
}
