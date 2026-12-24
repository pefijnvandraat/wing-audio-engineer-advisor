namespace WingAudioEngineerBridge.Analysis;

public sealed record AudioMapping(int Input, string Role, int? ConsoleChannel, string TapPoint);
public sealed record AudioMappingConfiguration(string DeviceName, IReadOnlyList<AudioMapping> Mappings);

public sealed class AudioMappings
{
    private static readonly string[] Roles = ["Unassigned", "Channel", "FOH Left", "FOH Right", "Stream Left", "Stream Right"];
    private AudioMappingConfiguration _configuration = new("", Array.Empty<AudioMapping>());

    public AudioMappingConfiguration Get() => Volatile.Read(ref _configuration);

    public void Set(AudioMappingConfiguration configuration)
    {
        if (configuration is null || string.IsNullOrWhiteSpace(configuration.DeviceName) ||
            configuration.DeviceName.Length > 256 || configuration.Mappings is null || configuration.Mappings.Count > 48)
            throw new ArgumentException("Provide a driver name and up to 48 input mappings.");
        var mappings = configuration.Mappings.ToArray();
        if (mappings.Any(mapping => mapping is null || mapping.Input is < 1 or > 48 ||
                !Roles.Contains(mapping.Role, StringComparer.Ordinal) ||
                mapping.ConsoleChannel is < 1 or > 40 ||
                mapping.TapPoint is null || mapping.TapPoint.Length > 80) ||
            mappings.Select(mapping => mapping.Input).Distinct().Count() != mappings.Length ||
            mappings.Where(mapping => mapping.Role is "FOH Left" or "FOH Right" or "Stream Left" or "Stream Right")
                .GroupBy(mapping => mapping.Role).Any(group => group.Count() > 1))
            throw new ArgumentException("Input numbers and output roles must be unique; use channels 1 to 40 and valid roles.");
        Volatile.Write(ref _configuration, new AudioMappingConfiguration(configuration.DeviceName, mappings));
    }
}
