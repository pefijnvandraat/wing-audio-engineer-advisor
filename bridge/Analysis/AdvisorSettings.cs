using System.Text.Json;

namespace WingAudioEngineerBridge.Analysis;

public sealed record PeakThresholds(double WarningDbfs = -6, double CriticalDbfs = -3);
public sealed record AdvisorConfiguration(PeakThresholds PeakThresholds);

public sealed class AdvisorSettings
{
    private readonly object _gate = new();
    private readonly string? _path;
    private AdvisorConfiguration _configuration = new(new PeakThresholds());

    public AdvisorSettings(string? path = null)
    {
        _path = path;
        if (path is null || !File.Exists(path)) return;
        _configuration = Validate(JsonSerializer.Deserialize<AdvisorConfiguration>(File.ReadAllText(path))
            ?? throw new InvalidDataException("Advisor settings are empty or invalid."));
    }

    public AdvisorConfiguration Get() => Volatile.Read(ref _configuration);

    public void Set(AdvisorConfiguration configuration)
    {
        var validated = Validate(configuration);
        lock (_gate)
        {
            if (_path is not null)
            {
                var directory = Path.GetDirectoryName(_path)
                    ?? throw new InvalidOperationException("Advisor settings require a parent directory.");
                Directory.CreateDirectory(directory);
                var temporary = _path + ".tmp";
                File.WriteAllText(temporary, JsonSerializer.Serialize(validated));
                File.Move(temporary, _path, true);
            }
            Volatile.Write(ref _configuration, validated);
        }
    }

    public static AdvisorConfiguration Validate(AdvisorConfiguration configuration)
    {
        ValidatePeakThresholds(configuration?.PeakThresholds);
        return configuration!;
    }

    public static void ValidatePeakThresholds(PeakThresholds? peaks)
    {
        if (peaks is null || !double.IsFinite(peaks.WarningDbfs) || !double.IsFinite(peaks.CriticalDbfs) ||
            peaks.WarningDbfs < -90 || peaks.CriticalDbfs > 0 || peaks.WarningDbfs >= peaks.CriticalDbfs)
            throw new ArgumentException("Peak warning must be at least -90 dBFS and below the critical threshold, which cannot exceed 0 dBFS.");
    }
}
