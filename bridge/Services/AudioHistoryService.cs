using WingAudioEngineerBridge.Analysis;
using WingAudioEngineerBridge.Audio;

namespace WingAudioEngineerBridge.Services;

public sealed record AudioHistoryStatus(DateTimeOffset? LastSaved, string? LastError);

public sealed class AudioHistoryService : BackgroundService
{
    private readonly ASIOCaptureManager _capture;
    private readonly AudioHistoryStore _store;
    private readonly AudioMappings _mappings;
    private readonly ConsoleMonitor _monitor;
    private readonly ILogger<AudioHistoryService> _logger;
    private AudioHistoryStatus _status = new(null, null);

    public AudioHistoryService(ASIOCaptureManager capture, AudioHistoryStore store, AudioMappings mappings,
        ConsoleMonitor monitor, ILogger<AudioHistoryService> logger)
    {
        _capture = capture;
        _store = store;
        _mappings = mappings;
        _monitor = monitor;
        _logger = logger;
    }

    public AudioHistoryStatus Status => Volatile.Read(ref _status);

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        using var timer = new PeriodicTimer(TimeSpan.FromSeconds(10));
        while (await timer.WaitForNextTickAsync(stoppingToken))
        {
            try
            {
                var state = _capture.State;
                var mapping = _mappings.Get();
                var monitor = _monitor.Status;
                if (!ReferenceEquals(mapping, _mappings.Get()) || state.CaptureId != _capture.State.CaptureId) continue;
                var monitoredIp = monitor.Active && monitor.LastError is null && monitor.StartedAt <= state.UpdatedAt &&
                    monitor.LastSuccess <= state.UpdatedAt && monitor.LastSuccess.HasValue &&
                    state.UpdatedAt - monitor.LastSuccess <= TimeSpan.FromSeconds(30) ? monitor.IpAddress : null;
                if (_store.Record(state, DateTimeOffset.UtcNow, mapping, monitoredIp,
                    monitoredIp is null ? null : monitor.StartedAt))
                    Volatile.Write(ref _status, new AudioHistoryStatus(state.UpdatedAt, null));
            }
            catch (Exception exception) when (exception is IOException or UnauthorizedAccessException)
            {
                _logger.LogError(exception, "Could not save audio measurement history.");
                Volatile.Write(ref _status, Status with { LastError = exception.Message });
            }
        }
    }
}
