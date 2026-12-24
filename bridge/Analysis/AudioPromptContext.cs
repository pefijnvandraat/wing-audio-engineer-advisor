using System.Text.Json;
using WingAudioEngineerBridge.Audio;

namespace WingAudioEngineerBridge.Analysis;

public static class AudioPromptContext
{
    public static string Create(AudioCaptureState state, DateTimeOffset now)
    {
        var age = now - state.UpdatedAt;
        var fresh = state.Active && state.LastError is null &&
            age >= TimeSpan.Zero && age <= TimeSpan.FromSeconds(2) &&
            state.Measurements.Count == state.InputChannels && state.InputChannels is >= 1 and <= 48;
        return JsonSerializer.Serialize(new
        {
            source = "ASIO input measurements, not raw audio",
            status = fresh ? "CURRENT" : "UNAVAILABLE OR STALE",
            observedAt = fresh ? (DateTimeOffset?)state.UpdatedAt : null,
            sampleRate = fresh ? (int?)state.SampleRate : null,
            bufferFrames = fresh ? (int?)state.BufferFrames : null,
            overruns = fresh ? (long?)state.Overruns : null,
            note = "Each measurement describes the latest captured buffer, not an integrated loudness or a verified mixer channel.",
            inputs = fresh ? state.Measurements.Select((measurement, index) => new
            {
                input = index + 1,
                peakDbfs = Finite(measurement.PeakDbfs),
                rmsDbfs = Finite(measurement.RmsDbfs),
                crestFactorDb = Finite(measurement.CrestFactorDb),
                measurement.NearFullScaleSamples,
                measurement.IsSilent
            }).ToArray() : null
        });
    }

    private static double? Finite(double value) => double.IsFinite(value) ? value : null;
}
