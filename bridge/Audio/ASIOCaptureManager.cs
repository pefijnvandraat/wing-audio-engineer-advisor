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
    DateTimeOffset? SpectrumEvaluatedAt,
    Guid? CaptureId = null,
    long ContinuityEpoch = 0,
    bool ContinuityPending = false)
{
    public bool IsFreshAt(DateTimeOffset now)
    {
        var age = now - UpdatedAt;
        return Active && LastError is null && !ContinuityPending && age >= TimeSpan.Zero && age <= TimeSpan.FromSeconds(2) &&
            InputChannels is >= 1 and <= 48 && Measurements.Count == InputChannels &&
            BufferFrames > 0 && SampleRate > 0;
    }
}

public sealed class ASIOCaptureManager : IAsyncDisposable
{
    private const int QueueCapacity = 4;
    private readonly AudioMappings _mappings;
    private readonly AdvisorSettings _advisorSettings;
    private readonly SemaphoreSlim _lifecycleGate = new(1, 1);
    private AsioDriverThread? _driverThread;
    private AsioDevice? _device;
    private Channel<AudioBlock>? _queue;
    private Task? _processingTask;
    private int _inputChannels;
    private long _overruns;
    private long _sequence;
    private long _lastDroppedSequence;
    private long _lastProcessedSequence;
    private string? _lastError;
    private AudioWindow? _window;
    private KWeightedLoudness? _loudness;
    private Task? _spectralTask;
    private SpectralResult? _spectralResult;
    private AudioCaptureState _state = new(
        false, null, 0, 0, 0, 0, null, DateTimeOffset.UtcNow, Array.Empty<AudioMeasurement>(), Array.Empty<AudioAdvice>(), null, null);

    public ASIOCaptureManager(AudioMappings mappings, AdvisorSettings advisorSettings)
    {
        _mappings = mappings;
        _advisorSettings = advisorSettings;
    }

    public AudioCaptureState State
    {
        get
        {
            var state = Volatile.Read(ref _state);
            var error = Volatile.Read(ref _lastError);
            var spectrum = Volatile.Read(ref _spectralResult);
            if (spectrum is not null && !ReferenceEquals(spectrum.Window, Volatile.Read(ref _window)))
                spectrum = null;
            return state with
            {
                LastError = error ?? state.LastError,
                Overruns = Interlocked.Read(ref _overruns),
                ContinuityPending = Interlocked.Read(ref _lastDroppedSequence) > Interlocked.Read(ref _lastProcessedSequence),
                Advice = spectrum is null ? state.Advice : state.Advice.Concat(spectrum.Advice).ToArray(),
                SpectrumEvaluatedAt = spectrum?.CapturedAt
            };
        }
    }

    public SpectrumSnapshot GetSpectrum(int input)
    {
        var window = FreshWindow();
        var result = window.Spectrum(input);
        if (!ReferenceEquals(window, Volatile.Read(ref _window)) || !State.IsFreshAt(DateTimeOffset.UtcNow))
            throw new InvalidOperationException("Capture changed while the spectrum was being read.");
        return result;
    }

    public StereoSnapshot GetStereo(int leftInput, int rightInput)
    {
        var window = FreshWindow();
        var result = window.Stereo(leftInput, rightInput);
        if (!ReferenceEquals(window, Volatile.Read(ref _window)) || !State.IsFreshAt(DateTimeOffset.UtcNow))
            throw new InvalidOperationException("Capture changed while stereo data was being read.");
        return result;
    }

    private AudioWindow FreshWindow()
    {
        if (!State.IsFreshAt(DateTimeOffset.UtcNow))
            throw new InvalidOperationException("Fresh, continuous audio capture is required.");
        return Volatile.Read(ref _window) ?? throw new InvalidOperationException("Audio capture is not active.");
    }

    public LoudnessSnapshot GetStereoLoudness(int leftInput, int rightInput)
    {
        var state = State;
        if (!state.IsFreshAt(DateTimeOffset.UtcNow))
            throw new InvalidOperationException("Fresh ASIO capture is required for loudness.");
        if (state.SampleRate != 48000)
            throw new NotSupportedException("K-weighted loudness is currently available only at 48000 Hz.");
        var window = Volatile.Read(ref _loudness)
            ?? throw new InvalidOperationException("Fresh K-weighted audio is not available.");
        var mapping = _mappings.Get();
        var result = window.Stereo(leftInput, rightInput, DateTimeOffset.UtcNow, mapping);
        if (!ReferenceEquals(window, Volatile.Read(ref _loudness)) || !ReferenceEquals(mapping, _mappings.Get()) ||
            !State.IsFreshAt(DateTimeOffset.UtcNow))
            throw new InvalidOperationException("The capture changed while loudness was being read.");
        return result;
    }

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

            _driverThread ??= new AsioDriverThread();
            AsioDevice? device = null;
            try
            {
                return await _driverThread.InvokeAsync(() =>
                {
                    if (!OperatingSystem.IsWindows()) throw new PlatformNotSupportedException("ASIO requires Windows.");
                    device = AsioDevice.Open(deviceName);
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

                    if (device.CurrentSampleRate != sampleRate)
                    {
                        throw new InvalidOperationException(
                            $"The driver is currently running at {device.CurrentSampleRate} Hz, not {sampleRate} Hz. Select its current rate; the advisor will not change it.");
                    }

                    device.InitRecording(new AsioRecordingOptions
                    {
                        InputChannels = Enumerable.Range(0, inputChannels).ToArray()
                    });
                    var queue = Channel.CreateBounded<AudioBlock>(new BoundedChannelOptions(QueueCapacity)
                    {
                        FullMode = BoundedChannelFullMode.Wait,
                        SingleReader = true,
                        SingleWriter = true
                    });

                    _inputChannels = inputChannels;
                    Volatile.Write(ref _window, new AudioWindow(inputChannels, device.CurrentSampleRate));
                    Volatile.Write(ref _loudness, device.CurrentSampleRate == 48000
                        ? new KWeightedLoudness(inputChannels, device.CurrentSampleRate) : null);
                    Volatile.Write(ref _spectralResult, null);
                    _queue = queue;
                    _processingTask = Task.Run(() => ProcessBlocksAsync(queue.Reader));
                    Interlocked.Exchange(ref _overruns, 0);
                    Interlocked.Exchange(ref _sequence, 0);
                    Interlocked.Exchange(ref _lastDroppedSequence, 0);
                    Interlocked.Exchange(ref _lastProcessedSequence, 0);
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
                        Array.Empty<AudioMeasurement>(), Array.Empty<AudioAdvice>(), null, null, Guid.NewGuid()));

                    device.AudioCaptured += OnAudioCaptured;
                    device.DriverResetRequest += OnDriverResetRequest;
                    device.Start();
                    _device = device;
                    return State;
                });
            }
            catch (Exception exception)
            {
                try
                {
                    if (device is not null)
                        await _driverThread.InvokeAsync(() =>
                        {
                            if (!OperatingSystem.IsWindows()) throw new PlatformNotSupportedException("ASIO requires Windows.");
                            device.Dispose();
                            return true;
                        });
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
                    Volatile.Write(ref _loudness, null);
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

            Exception? failure = null;
            try
            {
                await _driverThread!.InvokeAsync(() =>
                {
                    if (!OperatingSystem.IsWindows()) throw new PlatformNotSupportedException("ASIO requires Windows.");
                    device.AudioCaptured -= OnAudioCaptured;
                    device.DriverResetRequest -= OnDriverResetRequest;
                    device.Stop();
                    return true;
                });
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
                    await _driverThread!.InvokeAsync(() =>
                    {
                        if (!OperatingSystem.IsWindows()) throw new PlatformNotSupportedException("ASIO requires Windows.");
                        device.Dispose();
                        return true;
                    });
                }
                catch (Exception exception)
                {
                    failure ??= exception;
                    Volatile.Write(ref _lastError, exception.Message);
                }

                _device = null;
                Volatile.Write(ref _window, null);
                Volatile.Write(ref _loudness, null);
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
                Interlocked.Exchange(ref _lastDroppedSequence, sequence);
                Volatile.Write(ref _loudness, null);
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
        var tones = new SustainedToneTracker(_inputChannels);
        KWeightedLoudness? mappedWindow = null;
        AudioMappingConfiguration? lastMapping = null;
        long previousSequence = 0;
        var previousCapturedAt = default(DateTimeOffset);
        await foreach (var block in reader.ReadAllAsync())
        {
            try
            {
                var measurements = DSPAnalysisEngine.AnalyzeInterleaved(
                    block.Samples.AsSpan(0, block.SampleCount),
                    _inputChannels);
                var capturedAt = block.CapturedAt;
                if (CaptureContinuity.HasGap(previousSequence, block.Sequence, previousCapturedAt,
                    capturedAt, block.Frames, State.SampleRate))
                {
                    Volatile.Write(ref _window, new AudioWindow(_inputChannels, State.SampleRate));
                    Volatile.Write(ref _loudness, State.SampleRate == 48000
                        ? new KWeightedLoudness(_inputChannels, State.SampleRate) : null);
                    Volatile.Write(ref _spectralResult, null);
                    accumulator = new AudioAdviceAccumulator(_inputChannels);
                    tones = new SustainedToneTracker(_inputChannels);
                    var state = Volatile.Read(ref _state);
                    Volatile.Write(ref _state, state with
                    {
                        Advice = Array.Empty<AudioAdvice>(),
                        AdviceEvaluatedAt = null,
                        ContinuityEpoch = state.ContinuityEpoch + 1
                    });
                }
                previousSequence = block.Sequence;
                previousCapturedAt = capturedAt;
                Volatile.Read(ref _window)?.Append(block.Samples.AsSpan(0, block.SampleCount), capturedAt);
                var loudness = Volatile.Read(ref _loudness);
                var mapping = _mappings.Get();
                if (loudness is not null && (!ReferenceEquals(loudness, mappedWindow) || !ReferenceEquals(mapping, lastMapping)))
                {
                    var left = mapping.DeviceName == State.DeviceName
                        ? mapping.Mappings.FirstOrDefault(item => item.Role == "Stream Left")?.Input : null;
                    var right = mapping.DeviceName == State.DeviceName
                        ? mapping.Mappings.FirstOrDefault(item => item.Role == "Stream Right")?.Input : null;
                    if (!left.HasValue || !right.HasValue || left == right || left > _inputChannels || right > _inputChannels)
                        left = right = null;
                    loudness.SetStreamInputs(left, right, mapping);
                    mappedWindow = loudness;
                    lastMapping = mapping;
                }
                loudness?.Append(block.Samples.AsSpan(0, block.SampleCount), capturedAt);
                var current = Volatile.Read(ref _state);
                var advice = accumulator.Add(measurements, capturedAt, block.Frames, _advisorSettings.Get().PeakThresholds);
                if (advice is not null && (_spectralTask is null || _spectralTask.IsCompleted))
                    ScheduleSpectralAnalysis(tones);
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
                Interlocked.Exchange(ref _lastProcessedSequence, block.Sequence);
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

    private void ScheduleSpectralAnalysis(SustainedToneTracker tones)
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
                        new SpectralResult(window, snapshot.CapturedAt, SpectralAdvice.Evaluate(snapshot.Summaries, snapshot.CapturedAt)
                            .Concat(tones.Evaluate(snapshot.Summaries, snapshot.CapturedAt))
                            .Concat(SpectralOverlapAdvice.Evaluate(snapshot.Summaries, snapshot.CapturedAt)).ToArray()));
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
        try { await StopAsync(CancellationToken.None); }
        finally
        {
            if (OperatingSystem.IsWindows()) _driverThread?.Dispose();
            _lifecycleGate.Dispose();
        }
    }

    private readonly record struct AudioBlock(float[] Samples, int SampleCount, int Frames, DateTimeOffset CapturedAt, long Sequence);
    private sealed record SpectralResult(AudioWindow Window, DateTimeOffset CapturedAt, IReadOnlyList<AudioAdvice> Advice);
}
