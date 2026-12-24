using System.Globalization;
using WingAudioEngineerBridge.Audio;

namespace WingAudioEngineerBridge.Analysis;

public static class SpectralOverlapAdvice
{
    private const int MaximumObservations = 8;

    public static IReadOnlyList<AudioAdvice> Evaluate(IReadOnlyList<SpectrumSummary> summaries, DateTimeOffset timestamp)
    {
        var candidates = new List<(int First, int Second, double Frequency, double Strength)>();
        for (var first = 0; first < summaries.Count; first++)
        {
            if (!Eligible(summaries[first])) continue;
            for (var second = first + 1; second < summaries.Count; second++)
            {
                var left = summaries[first];
                var right = summaries[second];
                if (!Eligible(right) || Math.Abs(left.RmsDbfs - right.RmsDbfs) > 12 ||
                    Math.Abs(left.DominantFrequencyHz!.Value - right.DominantFrequencyHz!.Value) >
                        Math.Max(left.BinWidthHz, right.BinWidthHz))
                    continue;
                candidates.Add((first, second,
                    (left.DominantFrequencyHz.Value + right.DominantFrequencyHz.Value) / 2,
                    Math.Min(left.RmsDbfs, right.RmsDbfs)));
            }
        }

        return candidates.OrderByDescending(candidate => candidate.Strength)
            .ThenBy(candidate => candidate.First).ThenBy(candidate => candidate.Second)
            .Take(MaximumObservations)
            .Select(candidate => new AudioAdvice(candidate.First + 1, "INFO",
                $"Inputs {candidate.First + 1} and {candidate.Second + 1} have prominent energy near {candidate.Frequency.ToString("F0", CultureInfo.InvariantCulture)} Hz in the same short window. This may indicate frequency competition but does not prove masking; stereo pairs and unison sources can overlap naturally.",
                "ASIO input FFT, shared short window", timestamp, "SPECTRAL_OVERLAP", candidate.Second + 1,
                Evidence: $"Both inputs show prominent energy near {candidate.Frequency.ToString("F0", CultureInfo.InvariantCulture)} Hz in one window.",
                Interpretation: "Frequency overlap may be normal and does not establish audible masking.",
                SuggestedAction: "Listen to the sources together in the relevant mix.", Confidence: "LOW for masking",
                Verification: "Verify signal paths and compare in context before considering complementary EQ."))
            .ToArray();
    }

    private static bool Eligible(SpectrumSummary summary) =>
        double.IsFinite(summary.RmsDbfs) && summary.RmsDbfs > -60 &&
        summary.DominantFrequencyHz.HasValue && double.IsFinite(summary.DominantFrequencyHz.Value) &&
        summary.DominantFraction is >= 0.25 && double.IsFinite(summary.BinWidthHz) && summary.BinWidthHz > 0;
}
