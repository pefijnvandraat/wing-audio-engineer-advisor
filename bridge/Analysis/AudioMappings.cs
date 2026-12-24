using System.Text.Json;

namespace WingAudioEngineerBridge.Analysis;

public sealed record AudioMapping(int Input, string Role, int? ConsoleChannel, string TapPoint, string? InstrumentRole = null);
public sealed record AudioMappingConfiguration(string DeviceName, IReadOnlyList<AudioMapping> Mappings,
    Guid Revision = default, DateTimeOffset? UpdatedAt = null);

public sealed class AudioMappings
{
    private static readonly string[] Roles = ["Unassigned", "Channel", "FOH Left", "FOH Right", "Stream Left", "Stream Right"];
    private static readonly string[] InstrumentRoles = ["Kick", "Snare", "Hi-Hat", "Toms", "Overheads", "Bass Guitar",
        "Electric Guitar", "Acoustic Guitar", "Keyboard", "Piano", "Lead Vocal", "Backing Vocal", "Speech",
        "Playback", "Ambient Microphone", "Other"];
    private readonly object _gate = new();
    private readonly string? _path;
    private AudioMappingConfiguration _configuration = new("", Array.Empty<AudioMapping>());

    public AudioMappings(string? path = null)
    {
        _path = path;
        if (path is null || !File.Exists(path)) return;
        var stored = JsonSerializer.Deserialize<AudioMappingConfiguration>(File.ReadAllText(path))
            ?? throw new InvalidDataException("Saved audio mapping is empty or invalid.");
        _configuration = Validate(stored);
        if (_configuration.Revision == Guid.Empty)
            _configuration = _configuration with { Revision = Guid.NewGuid(), UpdatedAt = DateTimeOffset.UtcNow };
    }

    public AudioMappingConfiguration Get() => Volatile.Read(ref _configuration);

    public void Set(AudioMappingConfiguration configuration)
    {
        var validated = Validate(configuration) with { Revision = Guid.NewGuid(), UpdatedAt = DateTimeOffset.UtcNow };
        lock (_gate)
        {
            if (_path is not null)
            {
                var directory = Path.GetDirectoryName(_path)
                    ?? throw new InvalidOperationException("Audio mapping requires a parent directory.");
                Directory.CreateDirectory(directory);
                var temporary = _path + ".tmp";
                File.WriteAllText(temporary, JsonSerializer.Serialize(validated));
                File.Move(temporary, _path, true);
            }
            Volatile.Write(ref _configuration, validated);
        }
    }

    private static AudioMappingConfiguration Validate(AudioMappingConfiguration configuration)
    {
        if (configuration is null || string.IsNullOrWhiteSpace(configuration.DeviceName) ||
            configuration.DeviceName.Length > 256 || configuration.Mappings is null || configuration.Mappings.Count > 48)
            throw new ArgumentException("Provide a driver name and up to 48 input mappings.");
        var mappings = configuration.Mappings.ToArray();
        if (mappings.Any(mapping => mapping is null || mapping.Input is < 1 or > 48 ||
                !Roles.Contains(mapping.Role, StringComparer.Ordinal) ||
                (mapping.InstrumentRole is not null && !InstrumentRoles.Contains(mapping.InstrumentRole, StringComparer.Ordinal)) ||
                mapping.ConsoleChannel is < 1 or > 40 ||
                mapping.TapPoint is null || mapping.TapPoint.Length > 80) ||
            mappings.Select(mapping => mapping.Input).Distinct().Count() != mappings.Length ||
            mappings.Where(mapping => mapping.Role is "FOH Left" or "FOH Right" or "Stream Left" or "Stream Right")
                .GroupBy(mapping => mapping.Role).Any(group => group.Count() > 1))
            throw new ArgumentException("Input numbers and output roles must be unique; use channels 1 to 40 and valid roles and instruments.");
        return new AudioMappingConfiguration(configuration.DeviceName, mappings, configuration.Revision, configuration.UpdatedAt);
    }
}
