using WingAudioEngineerBridge.Analysis;
using WingAudioEngineerBridge.Audio;

namespace WingAudioEngineerBridge.Services;

public sealed record AdviceTrackingStatus(DateTimeOffset? LastSaved, string? LastError);

public sealed class AdviceTrackingService : BackgroundService
{
    private readonly ASIOCaptureManager _capture;
    private readonly AdviceTracker _tracker;
    private readonly ILogger<AdviceTrackingService> _logger;
    private AdviceTrackingStatus _status = new(null, null);
    private (Guid CaptureId, long Epoch)? _lastContinuity;

    public AdviceTrackingService(ASIOCaptureManager capture, AdviceTracker tracker, ILogger<AdviceTrackingService> logger)
    {
        _capture = capture;
        _tracker = tracker;
        _logger = logger;
    }

    public AdviceTrackingStatus Status => Volatile.Read(ref _status);

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        using var timer = new PeriodicTimer(TimeSpan.FromMilliseconds(500));
        while (await timer.WaitForNextTickAsync(stoppingToken))
        {
            try
            {
                var now = DateTimeOffset.UtcNow;
                var state = _capture.State;
                if (!state.IsFreshAt(now) || state.CaptureId is not { } captureId)
                {
                    _tracker.BreakContinuity();
                    _lastContinuity = null;
                    continue;
                }
                var continuity = (captureId, state.ContinuityEpoch);
                if (_lastContinuity != continuity) _tracker.BreakContinuity();
                _lastContinuity = continuity;
                var levelSaved = TrackGroup(state, captureId, "LEVEL", state.AdviceEvaluatedAt, now);
                var spectralSaved = TrackGroup(state, captureId, "SPECTRAL", state.SpectrumEvaluatedAt, now);
                if (levelSaved || spectralSaved) Volatile.Write(ref _status, new AdviceTrackingStatus(now, null));
            }
            catch (Exception exception) when (exception is IOException or UnauthorizedAccessException or ArgumentException)
            {
                _tracker.BreakContinuity();
                _logger.LogError(exception, "Could not track audio advice.");
                Volatile.Write(ref _status, Status with { LastError = exception.Message });
            }
        }
    }

    private bool TrackGroup(AudioCaptureState state, Guid captureId, string group, DateTimeOffset? evaluatedAt, DateTimeOffset now)
    {
        if (!evaluatedAt.HasValue || evaluatedAt > now || now - evaluatedAt > TimeSpan.FromSeconds(2))
        {
            _tracker.BreakContinuity(captureId, group);
            return false;
        }
        var advice = SelectGroupAdvice(state.Advice, group);
        if (advice.Any(item => item.ObservedAt != evaluatedAt))
        {
            _tracker.BreakContinuity(captureId, group);
            return false;
        }
        return _tracker.Observe(captureId, group, evaluatedAt.Value, advice);
    }

    public static AudioAdvice[] SelectGroupAdvice(IReadOnlyList<AudioAdvice> advice, string group)
    {
        if (group is not ("LEVEL" or "SPECTRAL")) throw new ArgumentException("Unknown advice group.", nameof(group));
        return advice.Where(item => group == "LEVEL"
            ? item.Kind is "PEAK" or "LOW_CREST"
            : item.Kind is "LOW_FREQUENCY" or "SUSTAINED_TONE" or "POSSIBLE_FEEDBACK_GROWTH" or "SPECTRAL_OVERLAP").ToArray();
    }
}
