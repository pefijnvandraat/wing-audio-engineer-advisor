import { MAX_STUDIO_PARTS } from './studio'

/**
 * Live audio input: a microphone, USB audio interface or mixing desk captured
 * with getUserMedia. This module opens and closes the input. Only Live AI
 * sends it to the local service; no live mode records the sound.
 */

export type LiveErrorKind = 'unsupported' | 'insecure' | 'denied' | 'not-found' | 'device-gone' | 'busy' | 'unknown'

export class LiveInputError extends Error {
  constructor(
    readonly kind: LiveErrorKind,
    message: string,
  ) {
    super(message)
    this.name = 'LiveInputError'
  }
}

export interface LiveDevice {
  id: string
  label: string
}

export interface LiveSession {
  stream: MediaStream
  track: MediaStreamTrack
  deviceId: string
  label: string
  /** Channels the browser reports for the input, or null when it does not say. */
  channels: number | null
  sampleRate: number | null
  /** Sound processing the browser kept on although the app asked to turn it off. */
  processing: string[]
}

/** The parts of `navigator.mediaDevices` the live input uses, so tests can pass a fake. */
export interface MediaDevicesLike {
  getUserMedia?: (constraints: MediaStreamConstraints) => Promise<MediaStream>
  enumerateDevices?: () => Promise<MediaDeviceInfo[]>
  addEventListener?: (type: 'devicechange', listener: () => void) => void
  removeEventListener?: (type: 'devicechange', listener: () => void) => void
}

export interface LiveEnvironment {
  secure: boolean
  devices: MediaDevicesLike | undefined
}

export function browserEnvironment(): LiveEnvironment {
  if (typeof window === 'undefined') return { secure: false, devices: undefined }
  return { secure: window.isSecureContext, devices: navigator.mediaDevices as MediaDevicesLike | undefined }
}

/** Why live input cannot work in this browser, or null when it can. */
export function liveSupportProblem(env: LiveEnvironment): LiveInputError | null {
  if (!env.secure)
    return new LiveInputError(
      'insecure',
      'Live input needs a secure page. Open the app at http://localhost or http://127.0.0.1, or over https.',
    )
  if (!env.devices || typeof env.devices.getUserMedia !== 'function')
    return new LiveInputError(
      'unsupported',
      'This browser does not support live audio input. Use a current version of Chrome, Edge, Firefox or Safari.',
    )
  return null
}

/**
 * Prefer stereo for Mix and AI, or the widest available input for Studio. No
 * echo cancellation, noise suppression or automatic gain. Those are meant for
 * calls and would change levels and stereo.
 */
export function audioConstraints(deviceId: string, studio = false): MediaStreamConstraints {
  return {
    audio: {
      ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
      channelCount: { ideal: studio ? MAX_STUDIO_PARTS : 2 },
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
    },
    video: false,
  }
}

/** Turns a getUserMedia failure into a message that says what happened and what to do. */
export function describeCaptureError(err: unknown, deviceChosen: boolean): LiveInputError {
  if (err instanceof LiveInputError) return err
  const name = err instanceof DOMException || err instanceof Error ? err.name : ''
  switch (name) {
    case 'NotAllowedError':
    case 'PermissionDeniedError':
    case 'SecurityError':
      return new LiveInputError(
        'denied',
        'Access to audio inputs was blocked. Allow microphone access for this page in the browser (the icon in the address bar or the site settings), then press Start again.',
      )
    case 'NotFoundError':
    case 'DevicesNotFoundError':
      return new LiveInputError(
        'not-found',
        'No audio input was found. Connect a microphone, audio interface or mixing desk, then press Start again.',
      )
    case 'OverconstrainedError':
    case 'ConstraintNotSatisfiedError':
      return deviceChosen
        ? new LiveInputError('device-gone', 'The selected input is not available any more. Choose another input and press Start.')
        : new LiveInputError('not-found', 'No suitable audio input was found. Connect an input and press Start again.')
    case 'NotReadableError':
    case 'TrackStartError':
    case 'AbortError':
      return new LiveInputError(
        'busy',
        'The input could not be opened. Another program may be using it, or the system blocked it. Close the other program or choose another input.',
      )
    default:
      return new LiveInputError('unknown', 'The input could not be started. Try again, or choose another input.')
  }
}

/**
 * Audio inputs for the picker. Before access is allowed, browsers hide the
 * names (and sometimes the ids), so neutral names are used until then.
 */
export async function listInputs(devices: MediaDevicesLike | undefined): Promise<{ inputs: LiveDevice[]; labelled: boolean }> {
  if (!devices || typeof devices.enumerateDevices !== 'function') return { inputs: [], labelled: false }
  let all: MediaDeviceInfo[]
  try {
    all = await devices.enumerateDevices()
  } catch {
    return { inputs: [], labelled: false }
  }
  const inputs: LiveDevice[] = []
  const seen = new Set<string>()
  let labelled = false
  for (const d of all) {
    if (d.kind !== 'audioinput' || !d.deviceId || seen.has(d.deviceId)) continue
    seen.add(d.deviceId)
    if (d.label) labelled = true
    inputs.push({ id: d.deviceId, label: d.label || `Audio input ${inputs.length + 1}` })
  }
  return { inputs, labelled }
}

export function describeChannels(channels: number | null, studio = false): string {
  if (studio) return channels === null ? 'channel count unknown; using input 1' : `${channels} channel${channels === 1 ? '' : 's'}`
  if (channels === null) return 'channels not reported by the browser'
  if (channels === 1) return 'mono (1 channel)'
  if (channels === 2) return 'stereo (2 channels)'
  return `${channels} channels (channels 1 and 2 are used as left and right)`
}

// Some Chromium builds expose all the audio planes here but only two through
// createMediaStreamSource. Other browsers expose a video-only API or none.
type TrackProcessor = new (options: { track: MediaStreamTrack; maxBufferSize: number }) => {
  readable: ReadableStream<AudioData>
}

export function cancelStudioFrames(reader: ReadableStreamDefaultReader<AudioData>): void {
  void reader.cancel().catch((error: unknown) => console.warn('Could not cancel the Studio frame reader:', error))
}

export async function openStudioFrames(session: LiveSession) {
  const Processor = (window as Window & { MediaStreamTrackProcessor?: TrackProcessor }).MediaStreamTrackProcessor
  if (!Processor || !window.AudioData || (session.channels !== null && session.channels <= 2)) return null
  let reader: ReadableStreamDefaultReader<AudioData>
  try {
    reader = new Processor({ track: session.track, maxBufferSize: 8 }).readable.getReader()
  } catch (error) {
    if (error instanceof TypeError || (error instanceof DOMException && error.name === 'NotSupportedError')) return null
    throw error
  }
  const timeout = window.setTimeout(() => cancelStudioFrames(reader), 5000)
  try {
    const { value } = await reader.read()
    if (!value) {
      // A busy renderer can delay the first frame. Switching silently to a
      // stereo downmix would put several instruments on the wrong channels.
      if (session.channels !== null) throw new Error('The browser did not deliver separate audio channels.')
      return null
    }
    const channels = value.numberOfChannels
    value.close()
    return { channels, reader }
  } finally {
    window.clearTimeout(timeout)
  }
}

function stopStream(stream: MediaStream): void {
  for (const track of stream.getTracks()) track.stop()
}

export interface LiveCaptureEvents {
  /** The device was unplugged or the system ended the input. */
  onEnded: (session: LiveSession) => void
  /** The system paused (true) or resumed (false) the input without ending it. */
  onMuteChange: (session: LiveSession, muted: boolean) => void
}

/**
 * Opens one input at a time. A newer open() or a close() always wins: a
 * stream that arrives after its request was replaced is stopped at once, so
 * repeated Start and Stop clicks never leave an input running.
 */
export class LiveCapture {
  private current: { session: LiveSession; detach: () => void } | null = null
  private token = 0

  constructor(
    private readonly environment: () => LiveEnvironment,
    private readonly events: LiveCaptureEvents,
  ) {}

  get session(): LiveSession | null {
    return this.current?.session ?? null
  }

  /** Requests the input. Resolves null when a later open() or close() replaced this request. */
  async open(deviceId: string, studio = false): Promise<LiveSession | null> {
    this.release()
    const token = ++this.token
    const env = this.environment()
    const problem = liveSupportProblem(env)
    if (problem) throw problem
    let stream: MediaStream
    try {
      stream = await (env.devices as Required<MediaDevicesLike>).getUserMedia(audioConstraints(deviceId, studio))
    } catch (err) {
      if (token !== this.token) return null
      throw describeCaptureError(err, deviceId !== '')
    }
    if (token !== this.token) {
      stopStream(stream)
      return null
    }
    const track = stream.getAudioTracks()[0]
    if (!track) {
      stopStream(stream)
      throw new LiveInputError('not-found', 'The browser returned no audio for this input. Choose another input.')
    }
    const settings: MediaTrackSettings = typeof track.getSettings === 'function' ? track.getSettings() : {}
    const processing: string[] = []
    if (settings.echoCancellation) processing.push('echo cancellation')
    if (settings.noiseSuppression) processing.push('noise suppression')
    if (settings.autoGainControl) processing.push('automatic gain')
    const session: LiveSession = {
      stream,
      track,
      deviceId: settings.deviceId ?? deviceId,
      label: track.label || 'Default input',
      channels: typeof settings.channelCount === 'number' && settings.channelCount > 0 ? settings.channelCount : null,
      sampleRate: typeof settings.sampleRate === 'number' ? settings.sampleRate : null,
      processing,
    }
    const onEnded = () => {
      if (this.current?.session !== session) return
      this.release()
      this.events.onEnded(session)
    }
    const onMute = () => this.events.onMuteChange(session, true)
    const onUnmute = () => this.events.onMuteChange(session, false)
    track.addEventListener('ended', onEnded)
    track.addEventListener('mute', onMute)
    track.addEventListener('unmute', onUnmute)
    this.current = {
      session,
      detach: () => {
        track.removeEventListener('ended', onEnded)
        track.removeEventListener('mute', onMute)
        track.removeEventListener('unmute', onUnmute)
      },
    }
    return session
  }

  /** Stops the input and cancels a request that is still waiting for permission. */
  close(): void {
    this.token++
    this.release()
  }

  private release(): void {
    const c = this.current
    if (!c) return
    this.current = null
    c.detach()
    stopStream(c.session.stream)
  }
}
