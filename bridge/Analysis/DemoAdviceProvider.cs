using WingAudioEngineerBridge.Audio;

namespace WingAudioEngineerBridge.Analysis;

public sealed record DemoAdviceResult(string Source, DateTimeOffset GeneratedAt, IReadOnlyList<AudioAdvice> Advice);

public static class DemoAdviceProvider
{
    public static DemoAdviceResult Create(DateTimeOffset now, PeakThresholds? thresholds = null)
    {
        const int channels = 16;
        const int rate = 48000;
        const int frames = AudioWindow.WindowSize;
        var samples = new float[frames * channels];
        var channelSamples = Enumerable.Range(0, channels).Select(_ => new float[frames]).ToArray();
        var alternates = now.ToUnixTimeSeconds() % 2 == 0;
        for (var frame = 0; frame < frames; frame++)
        {
            var bass = (float)Math.Sin(2 * Math.PI * 58.59375 * frame / rate);
            for (var channel = 0; channel < channels; channel++)
            {
                var frequency = channel is 6 or 11 ? 996.09375 : (20 + channel * 12) * (double)rate / frames;
                var mid = (float)Math.Sin(2 * Math.PI * frequency * frame / rate);
                var sample = channel switch
                {
                    1 when frame == 100 => alternates ? 1f : 0.9995f,
                    6 => (alternates ? 0.8f : 0.85f) * mid,
                    10 => 0.5f * bass,
                    11 => 0.3f * mid,
                    _ => 0.05f * mid
                };
                samples[frame * channels + channel] = sample;
                channelSamples[channel][frame] = sample;
            }
        }

        var measurements = DSPAnalysisEngine.AnalyzeInterleaved(samples, channels);
        var accumulator = new AudioAdviceAccumulator(channels);
        accumulator.Add(measurements, now - TimeSpan.FromSeconds(1), frames, thresholds);
        var peaks = accumulator.Add(measurements, now, frames, thresholds) ?? Array.Empty<AudioAdvice>();
        var summaries = channelSamples.Select(channel => DSPAnalysisEngine.AnalyzeSpectralBalance(channel, rate)).ToArray();
        var advice = peaks.Concat(SpectralAdvice.Evaluate(summaries, now))
            .Concat(SpectralOverlapAdvice.Evaluate(summaries, now))
            .Select(item => item with { Source = "SIMULATED demonstration input" }).ToArray();
        return new DemoAdviceResult("SIMULATED — generated locally, not audio or mixer data", now, advice);
    }
}
