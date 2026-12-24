namespace WingAudioEngineerBridge.Audio;

public static class CaptureContinuity
{
    public static bool HasGap(long previousSequence, long sequence, DateTimeOffset previousAt,
        DateTimeOffset capturedAt, int frames, int sampleRate)
    {
        if (previousSequence == 0) return false;
        if (frames <= 0 || sampleRate <= 0) throw new ArgumentOutOfRangeException(nameof(frames));
        var elapsed = capturedAt - previousAt;
        var tolerance = TimeSpan.FromSeconds(Math.Max(0.5, 2d * frames / sampleRate + 0.1));
        return sequence != previousSequence + 1 || elapsed < TimeSpan.Zero || elapsed > tolerance;
    }
}
