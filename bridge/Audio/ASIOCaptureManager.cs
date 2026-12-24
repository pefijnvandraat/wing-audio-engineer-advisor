using System.Buffers;
using System.Runtime.ExceptionServices;
using System.Threading.Channels;
using NAudio.Wave;
using WingAudioEngineerBridge.Analysis;

namespace WingAudioEngineerBridge.Audio;

public sealed record AudioCaptureState(
    bool Active,
    string? DeviceName,
    int SampleRate,
    int InputChannels,
    int BufferFrames,
    long Overruns,
    string? LastError,
    DateTimeOffset UpdatedAt,
    IReadOnlyList<AudioMeasurement> Measurements,
    IReadOnlyList<AudioAdvice> Advice,
    DateTimeOffset? AdviceEvaluatedAt,
    DateTimeOffset? SpectrumEvaluatedAt);

public sealed class ASIOCaptureManager : IAsyncDisposable
{
    private const int QueueCapacity = 4;
    private readonly SemaphoreSlim _lifecycleGate = new(1, 1);
    private AsioDevice? _device;
    private Channel<AudioBlock>? _queue;
    private Task? _processingTask;
    private int _inputChannels;
    private long _overruns;
    private long _sequence;
    private string? _lastError;
    private AudioWindow? _window;
    private Task? _spectralTask;
    private SpectralResult? _spectralResult;
    private AudioCaptureState _state = new(
        false, null, 0, 0, 0, 0, null, DateTimeOffset.UtcNow, Array.Empty<AudioMeasurement>(), Array.Empty<AudioAdvice>(), null, null);

    public AudioCaptureState State
    {
        get
        {
            var state = Volatile.Read(ref _state);
            var error = Volatile.Read(ref _lastError);
            var spectrum = Volatile.Read(ref _spectralResult);
            return state with
            {
                LastError = error ?? state.LastError,
                Advice = spectrum is null ? state.Advice : state.Advice.Concat(spectrum.Advice).ToArray(),
                SpectrumEvaluatedAt = spectrum?.CapturedAt
            };
        }
    }

    public SpectrumSnapshot GetSpectrum(int input) =>
        Volatile.Read(ref _window)?.Spectrum(input)
        ?? throw new InvalidOperationException("Audio capture is not active.");

    public StereoSnapshot GetStereo(int leftInput, int rightInput) =>
        Volatile.Read(ref _window)?.Stereo(leftInput, rightInput)
        ?? throw new InvalidOperationException("Audio capture is not active.");

    public static IReadOnlyList<string> GetDeviceNames()
    {
        if (!OperatingSystem.IsWindows())
        {
            return Array.Empty<string>();
        }

        return AsioDevice.GetDriverNames();
    }

    public async Task<AudioCaptureState> StartAsync(
        string deviceName,
        int inputChannels,
        int sampleRate,
        CancellationToken cancellationToken)
    {
        if (!OperatingSystem.IsWindows())
        {
            throw new PlatformNotSupportedException("ASIO capture is supported only on Windows.");
        }

        if (string.IsNullOrWhiteSpace(deviceName))
        {
            throw new ArgumentException("Select an ASIO device by its enumerated name.", nameof(deviceName));
        }

        if (inputChannels is < 1 or > 48)
        {
            throw new ArgumentOutOfRangeException(nameof(inputChannels), "Input channel count must be between 1 and 48.");
        }

        if (sampleRate <= 0)
        {
            throw new ArgumentOutOfRangeException(nameof(sampleRate));
        }

        await _lifecycleGate.WaitAsync(cancellationToken);
        try
        {
            if (_device is not null)
            {
                throw new InvalidOperationException("Stop the current ASIO capture before starting another device.");
            }

            if (!GetDeviceNames().Contains(deviceName, StringComparer.Ordinal))
            {
                throw new ArgumentException("The selected ASIO device is not in the current device list.", nameof(deviceName));
            }

            var device = AsioDevice.Open(deviceName);
            try
            {
                var availableInputs = device.Capabilities.AllInputChannels.Length;
                if (inputChannels > availableInputs)
                {
                    throw new ArgumentOutOfRangeException(
                        nameof(inputChannels),
                        $"The selected driver exposes {availableInputs} input channels.");
                }

                if (!device.IsSampleRateSupported(sampleRate))
                {
                    throw new NotSupportedException($"The selected ASIO driver does not support {sampleRate} Hz.");
                }

                device.InitRecording(new AsioRecordingOptions
                {
                    InputChannels = Enumerable.Range(0, inputChannels).ToArray(),
                    SampleRate = sampleRate
                });
                var queue = Channel.CreateBounded<AudioBlock>(new BoundedChannelOptions(QueueCapacity)
                {
                    FullMode = BoundedChannelFullMode.Wait,
                    SingleReader = true,
                    SingleWriter = true
                });

                _inputChannels = inputChannels;
                Volatile.Write(ref _window, new AudioWindow(inputChannels, device.CurrentSampleRate));
                Volatile.Write(ref _spectralResult, null);
                _queue = queue;
                _processingTask = Task.Run(() => ProcessBlocksAsync(queue.Reader));
                Interlocked.Exchange(ref _overruns, 0);
                Interlocked.Exchange(ref _sequence, 0);
                Volatile.Write(ref _lastError, null);
                Volatile.Write(ref _state, new AudioCaptureState(
                    true,
                    deviceName,
                    device.CurrentSampleRate,
                    inputChannels,
                    0,
                    0,
                    null,
                    DateTimeOffset.UtcNow,
                    Array.Empty<AudioMeasurement>(), Array.Empty<AudioAdvice>(), null, null));

                device.AudioCaptured += OnAudioCaptured;
                device.DriverResetRequest += OnDriverResetRequest;
                device.Start();
                _device = device;
                return State;
            }
            catch (Exception exception)
            {
                try
                {
                    device.Dispose();
                }
                finally
                {
                    _queue?.Writer.TryComplete();
                    if (_processingTask is not null)
                    {
                        await _processingTask;
                    }

                    _queue = null;
                    _processingTask = null;
                    Volatile.Write(ref _window, null);
                    Volatile.Write(ref _lastError, exception.Message);
                    Volatile.Write(ref _state, new AudioCaptureState(
                        false, null, 0, 0, 0, Interlocked.Read(ref _overruns), exception.Message,
                        DateTimeOffset.UtcNow, Array.Empty<AudioMeasurement>(), Array.Empty<AudioAdvice>(), null, null));
                }

                throw;
            }
        }
        finally
        {
            _lifecycleGate.Release();
        }
    }

    public async Task<AudioCaptureState> StopAsync(CancellationToken cancellationToken)
    {
        await _lifecycleGate.WaitAsync(cancellationToken);
        try
        {
            var device = _device;
            if (device is null)
            {
                return State;
            }

            if (!OperatingSystem.IsWindows())
            {
                throw new PlatformNotSupportedException("ASIO capture is supported only on Windows.");
            }

            device.AudioCaptured -= OnAudioCaptured;
            device.DriverResetRequest -= OnDriverResetRequest;
            Exception? failure = null;
            try
            {
                device.Stop();
            }
            catch (Exception exception)
            {
                failure = exception;
                Volatile.Write(ref _lastError, exception.Message);
            }

            _queue?.Writer.TryComplete();
            try
            {
                if (_processingTask is not null)
                {
                    await _processingTask;
                }
            }
            catch (Exception exception)
            {
                failure ??= exception;
                Volatile.Write(ref _lastError, exception.Message);
            }
            finally
            {
                try
                {
                    device.Dispose();
                }
                catch (Exception exception)
                {
                    failure ??= exception;
                    Volatile.Write(ref _lastError, exception.Message);
                }

                _device = null;
                Volatile.Write(ref _window, null);
                Volatile.Write(ref _spectralResult, null);
                _queue = null;
                _processingTask = null;
                var state = Volatile.Read(ref _state);
                Volatile.Write(ref _state, state with
                {
                    Active = false,
                    Overruns = Interlocked.Read(ref _overruns),
                    LastError = Volatile.Read(ref _lastError),
                    UpdatedAt = DateTimeOffset.UtcNow
                });
            }

            if (failure is not null)
            {
                ExceptionDispatchInfo.Capture(failure).Throw();
            }

            return State;
        }
        finally
        {
            _lifecycleGate.Release();
        }
    }

    private void OnAudioCaptured(object? sender, AsioAudioCapturedEventArgs args)
    {
        if (!OperatingSystem.IsWindows())
        {
            return;
        }

        var sequence = Interlocked.Increment(ref _sequence);
        if (args.ChannelCount != _inputChannels)
        {
            Volatile.Write(ref _lastError, "ASIO input buffer count differs from the selected channel count.");
            return;
        }

        var sampleCount = checked(args.Frames * _inputChannels);
        var samples = ArrayPool<float>.Shared.Rent(sampleCount);
        var queued = false;
        try
        {
            for (var channel = 0; channel < _inputChannels; channel++)
            {
                var channelSamples = args.GetChannel(channel);
                if (channelSamples.Length != args.Frames)
                {
                    throw new InvalidDataException("ASIO returned a channel buffer with an unexpected frame count.");
                }

                for (var frame = 0; frame < args.Frames; frame++)
                {
                    samples[frame * _inputChannels + channel] = channelSamples[frame];
                }
            }

            var queue = Volatile.Read(ref _queue);
            if (queue is not null &&
                queue.Writer.TryWrite(new AudioBlock(samples, sampleCount, args.Frames, DateTimeOffset.UtcNow, sequence)))
            {
                queued = true;
            }
            else
            {
                Interlocked.Increment(ref _overruns);
            }
        }
        catch (Exception exception)
        {
            Volatile.Write(ref _lastError, $"ASIO sample capture failed: {exception.Message}");
        }
        finally
        {
            if (!queued)
            {
                ArrayPool<float>.Shared.Return(samples);
            }
        }
    }

    private void OnDriverResetRequest(object? sender, EventArgs args) =>
        Volatile.Write(ref _lastError, "The ASIO driver requested a reset; verify the device before continuing.");

    private async Task ProcessBlocksAsync(ChannelReader<AudioBlock> reader)
    {
        var accumulator = new AudioAdviceAccumulator(_inputChannels);
        long previousSequence = 0;
        await foreach (var block in reader.ReadAllAsync())
        {
            try
            {
                var measurements = DSPAnalysisEngine.AnalyzeInterleaved(
                    block.Samples.AsSpan(0, block.SampleCount),
                    _inputChannels);
                var capturedAt = block.CapturedAt;
                if (previousSequence != 0 && block.Sequence != previousSequence + 1)
                {
                    Volatile.Write(ref _window, new AudioWindow(_inputChannels, State.SampleRate));
                    Volatile.Write(ref _spectralResult, null);
                    accumulator = new AudioAdviceAccumulator(_inputChannels);
                    var state = Volatile.Read(ref _state);
                    Volatile.Write(ref _state, state with { Advice = Array.Empty<AudioAdvice>(), AdviceEvaluatedAt = null });
                }
                previousSequence = block.Sequence;
                Volatile.Read(ref _window)?.Append(block.Samples.AsSpan(0, block.SampleCount), capturedAt);
                var current = Volatile.Read(ref _state);
                var advice = accumulator.Add(measurements, capturedAt);
                if (advice is not null && (_spectralTask is null || _spectralTask.IsCompleted))
                    ScheduleSpectralAnalysis();
                Volatile.Write(ref _state, current with
                {
                    BufferFrames = block.Frames,
                    Overruns = Interlocked.Read(ref _overruns),
                    LastError = Volatile.Read(ref _lastError),
                    UpdatedAt = capturedAt,
                    Measurements = measurements,
                    Advice = advice ?? current.Advice,
                    AdviceEvaluatedAt = advice is null ? current.AdviceEvaluatedAt : capturedAt
                });
            }

            catch (ArgumentException exception)
            {
                Volatile.Write(ref _lastError, $"DSP analysis rejected an ASIO buffer: {exception.Message}");
            }
            finally
            {
                ArrayPool<float>.Shared.Return(block.Samples);
            }
        }
    }

    private void ScheduleSpectralAnalysis()
    {
        var window = Volatile.Read(ref _window);
        if (window is null) return;
        _spectralTask = Task.Run(() =>
        {
            try
            {
                var snapshot = window.SpectralBalance();
                if (ReferenceEquals(window, Volatile.Read(ref _window)))
                    Volatile.Write(ref _spectralResult,
                        new SpectralResult(snapshot.CapturedAt, SpectralAdvice.Evaluate(snapshot.Summaries, snapshot.CapturedAt)));
            }
            catch (InvalidOperationException)
            {
                if (ReferenceEquals(window, Volatile.Read(ref _window)))
                    Volatile.Write(ref _spectralResult, null);
            }
            catch (Exception exception)
            {
                if (ReferenceEquals(window, Volatile.Read(ref _window)))
                {
                    Volatile.Write(ref _spectralResult, null);
                    Volatile.Write(ref _lastError, $"Spectral analysis failed: {exception.Message}");
                }
            }
        });
    }

    public async ValueTask DisposeAsync()
    {
        await StopAsync(CancellationToken.None);
        _lifecycleGate.Dispose();
    }

    private readonly record struct AudioBlock(float[] Samples, int SampleCount, int Frames, DateTimeOffset CapturedAt, long Sequence);
    private sealed record SpectralResult(DateTimeOffset CapturedAt, IReadOnlyList<AudioAdvice> Advice);
}
