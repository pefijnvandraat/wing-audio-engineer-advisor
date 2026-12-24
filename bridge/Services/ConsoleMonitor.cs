using System.Net;
using System.Net.Sockets;
using WingAudioEngineerBridge.Analysis;
using WingAudioEngineerBridge.Console;

namespace WingAudioEngineerBridge.Services;

public sealed record ConsoleMonitorStatus(bool Active, string? IpAddress, IReadOnlyList<int> Channels,
    DateTimeOffset? LastSuccess, string? LastError, DateTimeOffset? StartedAt = null, string? DumpWarning = null);

public sealed class ConsoleMonitor : IAsyncDisposable
{
    private readonly SemaphoreSlim _gate = new(1, 1);
    private readonly ConsoleStateStore _store;
    private readonly Func<WingOscClient> _clientFactory;
    private CancellationTokenSource? _cancellation;
    private Task? _task;
    private ConsoleMonitorStatus _status = new(false, null, Array.Empty<int>(), null, null);

    public ConsoleMonitor(ConsoleStateStore store) : this(store, () => new WingOscClient(TimeSpan.FromMilliseconds(1500))) { }
    public ConsoleMonitor(ConsoleStateStore store, Func<WingOscClient> clientFactory)
    {
        _store = store;
        _clientFactory = clientFactory;
    }
    public ConsoleMonitorStatus Status => Volatile.Read(ref _status);

    public async Task StartAsync(IPAddress ip, int[] channels, CancellationToken cancellationToken)
    {
        if (!WingOscClient.IsPrivateIPv4(ip) || channels.Length is < 1 or > 40 ||
            channels.Any(channel => channel is < 1 or > 40) || channels.Distinct().Count() != channels.Length)
            throw new ArgumentException("Select a private IPv4 address and 1 to 40 distinct channels numbered 1 to 40.");
        await _gate.WaitAsync(cancellationToken);
        try
        {
            if (_task is { IsCompleted: false }) throw new InvalidOperationException("Stop monitoring before starting a new selection.");
            if (_task is not null)
            {
                await _task;
                _cancellation?.Dispose();
            }
            _cancellation = new CancellationTokenSource();
            Volatile.Write(ref _status, new ConsoleMonitorStatus(true, ip.ToString(), channels.ToArray(), null, null, DateTimeOffset.UtcNow));
            _task = RunAsync(ip, channels.ToArray(), _cancellation.Token);
        }
        finally { _gate.Release(); }
    }

    public async Task StopAsync(CancellationToken cancellationToken)
    {
        await _gate.WaitAsync(cancellationToken);
        try
        {
            if (_task is null) return;
            _cancellation!.Cancel();
            await _task;
            _cancellation.Dispose();
            _cancellation = null;
            _task = null;
            Volatile.Write(ref _status, Status with { Active = false });
        }
        finally { _gate.Release(); }
    }

    private async Task RunAsync(IPAddress ip, int[] channels, CancellationToken cancellationToken)
    {
        var client = _clientFactory();
        var backoff = TimeSpan.FromSeconds(2);
        var processingOffset = 0;
        try
        {
            while (true)
            {
                try
                {
                    var processingCount = Math.Min(20, channels.Length - processingOffset);
                    var processingChannels = channels.Skip(processingOffset).Take(processingCount).ToArray();
                    string? dumpWarning = null;
                    await client.ReadPrioritizedMonitoringPassAsync(ip, channels, processingChannels, observation =>
                    {
                        _store.Save(ip.ToString(), observation);
                        Volatile.Write(ref _status, Status with { LastSuccess = observation.RetrievedAt });
                    }, processing => _store.SaveProcessing(ip.ToString(), processing), cancellationToken,
                        dump => _store.SaveDump(ip.ToString(), dump), (channel, warning) =>
                        {
                            _store.RemoveDump(ip.ToString(), channel);
                            dumpWarning = warning;
                        });
                    processingOffset = (processingOffset + processingCount) % channels.Length;
                    Volatile.Write(ref _status, Status with { LastError = null, DumpWarning = dumpWarning });
                    backoff = TimeSpan.FromSeconds(2);
                    await Task.Delay(TimeSpan.FromSeconds(1), cancellationToken);
                }
                catch (Exception exception) when (exception is SocketException or InvalidDataException or NotSupportedException)
                {
                    Volatile.Write(ref _status, Status with { LastError = exception.Message });
                    await Task.Delay(backoff, cancellationToken);
                    backoff = TimeSpan.FromSeconds(Math.Min(backoff.TotalSeconds * 2, 30));
                }
            }
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested) { }
        catch (Exception exception)
        {
            Volatile.Write(ref _status, Status with { Active = false, LastError = $"Monitoring stopped: {exception.Message}" });
        }
    }

    public async ValueTask DisposeAsync()
    {
        await StopAsync(CancellationToken.None);
        _gate.Dispose();
    }
}

public sealed record ConsoleMonitorRequest(string IpAddress, int[] Channels);
