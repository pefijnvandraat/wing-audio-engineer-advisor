/**
 * WebSocket clients for the two live services of the local backend:
 *  - Live AI: the page streams the stereo input to the service on this
 *    computer and receives the separated parts back.
 *  - Audio bridge: the service reads every channel of an audio interface and
 *    streams it to the page.
 * Both talk only to the service that served this page (or the development
 * proxy in front of it). Nothing is recorded or stored.
 */
import { decodeBridgeBlock, decodeOutputChunk, encodeInputBlock, type BridgeBlock, type OutputChunk } from './protocol.ts'

export type SocketFactory = (url: string) => WebSocket

export function localServiceProblem(hostname = window.location.hostname): string | null {
  return ['127.0.0.1', 'localhost', '[::1]'].includes(hostname)
    ? null
    : 'For live audio services, open this app on this computer at http://127.0.0.1:8000.'
}

export function serviceSocketUrl(path: string): string {
  const problem = localServiceProblem()
  if (problem) throw new Error(problem)
  const { protocol, host } = window.location
  return `${protocol === 'https:' ? 'wss' : 'ws'}://${host}${path}`
}

const defaultFactory: SocketFactory = (url) => new WebSocket(url)

type Json = Record<string, unknown>

interface SocketEvents {
  json(message: Json): void
  binary(data: ArrayBuffer): void
  /** The connection ended without a stop from this page. `opened` is false when it never connected. */
  lost(opened: boolean): void
}

/** One WebSocket session: sends a start message when open, a stop message on close. */
class ServiceSocket {
  private ws: WebSocket | null = null
  private opened = false
  private ended = false

  constructor(
    private readonly path: string,
    private readonly events: SocketEvents,
    private readonly factory: SocketFactory,
  ) {}

  open(start: Json): void {
    const ws = this.factory(serviceSocketUrl(this.path))
    ws.binaryType = 'arraybuffer'
    this.ws = ws
    ws.onopen = () => {
      this.opened = true
      ws.send(JSON.stringify(start))
    }
    ws.onmessage = (event: MessageEvent) => {
      if (this.ended) return
      if (typeof event.data === 'string') {
        let message: unknown
        try {
          message = JSON.parse(event.data)
        } catch {
          return
        }
        if (message && typeof message === 'object') this.events.json(message as Json)
      } else if (event.data instanceof ArrayBuffer) {
        this.events.binary(event.data)
      }
    }
    ws.onclose = () => {
      if (this.ended) return
      this.ended = true
      this.events.lost(this.opened)
    }
  }

  get bufferedAmount(): number {
    return this.ws?.bufferedAmount ?? 0
  }

  get isOpen(): boolean {
    return !this.ended && this.ws?.readyState === WebSocket.OPEN
  }

  sendBinary(data: ArrayBuffer): void {
    this.ws?.send(data)
  }

  /** Ends the session from this page; no `lost` event follows. */
  close(): void {
    if (this.ended) return
    this.ended = true
    const ws = this.ws
    this.ws = null
    if (!ws) return
    ws.onmessage = null
    ws.onclose = null
    ws.onopen = null
    if (ws.readyState === WebSocket.OPEN) {
      try {
        ws.send(JSON.stringify({ type: 'stop' }))
      } catch {
        // Closing anyway.
      }
    }
    if (ws.readyState === WebSocket.CONNECTING || ws.readyState === WebSocket.OPEN) ws.close(1000)
  }
}

const UNREACHABLE =
  'The local service is not reachable. Start it with start.ps1 (see the README), then press Start again.'

function text(value: unknown, fallback: string): string {
  return typeof value === 'string' && value ? value : fallback
}

function num(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

// Live AI -----------------------------------------------------------------------------

export interface AiReady {
  model: string
  modelLabel: string
  sources: string[]
  /** Sample rate of the returned parts. */
  sampleRate: number
  windowSeconds: number
  hopSeconds: number
  marginSeconds: number
  /** Measured time for one separation pass on this computer. */
  forwardSeconds: number
  /** Expected time between a sound and its separated parts. */
  delaySeconds: number
  device: string
  deviceName: string
}

export interface AiServiceStats {
  seq: number
  forwardSeconds: number
  skippedSeconds: number
  filledSeconds: number
  droppedChunks: number
}

export interface AiClientEvents {
  status(message: string): void
  ready(info: AiReady): void
  chunk(chunk: OutputChunk): void
  stats(stats: AiServiceStats): void
  failed(message: string): void
}

/** Audio waiting to be sent above this (about 3 s of input) is skipped instead of queued. */
export const MAX_UNSENT_BYTES = 1 << 20

export class LiveAIClient {
  private readonly socket: ServiceSocket
  private readyInfo: AiReady | null = null
  private failed = false
  /** Input blocks not sent because the connection was too slow. */
  unsentBlocks = 0
  sentBlocks = 0

  constructor(
    private readonly events: AiClientEvents,
    factory: SocketFactory = defaultFactory,
  ) {
    this.socket = new ServiceSocket(
      '/api/live/separate',
      {
        json: (m) => this.onJson(m),
        binary: (data) => {
          if (!this.readyInfo) return
          try {
            this.events.chunk(decodeOutputChunk(data))
          } catch (err) {
            this.fail(err instanceof Error ? err.message : 'The AI service sent an unreadable result.')
          }
        },
        lost: (opened) =>
          this.fail(opened ? 'The connection to the AI service was lost. Press Start to try again.' : UNREACHABLE),
      },
      factory,
    )
  }

  get ready(): AiReady | null {
    return this.readyInfo
  }

  start(sampleRate: number): void {
    this.socket.open({ type: 'start', sampleRate })
  }

  /** Sends one input block; skips it (the service fills the gap with silence) when the connection is backed up. */
  sendBlock(startFrame: number, left: Float32Array, right: Float32Array): boolean {
    if (!this.readyInfo || !this.socket.isOpen) return false
    if (this.socket.bufferedAmount > MAX_UNSENT_BYTES) {
      this.unsentBlocks++
      return false
    }
    this.socket.sendBinary(encodeInputBlock(startFrame, left, right))
    this.sentBlocks++
    return true
  }

  stop(): void {
    this.failed = true
    this.socket.close()
  }

  private onJson(m: Json): void {
    switch (m.type) {
      case 'status':
        this.events.status(text(m.message, 'Preparing'))
        break
      case 'ready':
        this.readyInfo = {
          model: text(m.model, 'umxhq'),
          modelLabel: text(m.modelLabel, text(m.model, 'AI model')),
          sources: Array.isArray(m.sources) ? m.sources.filter((s): s is string => typeof s === 'string') : [],
          sampleRate: num(m.sampleRate, 44100),
          windowSeconds: num(m.windowSeconds),
          hopSeconds: num(m.hopSeconds),
          marginSeconds: num(m.marginSeconds),
          forwardSeconds: num(m.forwardSeconds),
          delaySeconds: num(m.delaySeconds),
          device: text(m.device, 'cpu'),
          deviceName: text(m.deviceName, ''),
        }
        this.events.ready(this.readyInfo)
        break
      case 'stats':
        this.events.stats({
          seq: num(m.seq),
          forwardSeconds: num(m.forwardSeconds),
          skippedSeconds: num(m.skippedSeconds),
          filledSeconds: num(m.filledSeconds),
          droppedChunks: num(m.droppedChunks),
        })
        break
      case 'error':
        this.fail(text(m.message, 'Live AI stopped because of an error.'))
        break
    }
  }

  private fail(message: string): void {
    if (this.failed) return
    this.failed = true
    this.socket.close()
    this.events.failed(message)
  }
}

// Audio bridge -------------------------------------------------------------------------

export interface BridgeDeviceInfo {
  id: string
  name: string
  hostApi: string
  channels: number
  sampleRate: number
  simulated: boolean
  channelNames: string[] | null
}

function toDevice(raw: unknown): BridgeDeviceInfo | null {
  if (!raw || typeof raw !== 'object') return null
  const d = raw as Json
  if (typeof d.id !== 'string' || typeof d.name !== 'string') return null
  return {
    id: d.id,
    name: d.name,
    hostApi: text(d.hostApi, ''),
    channels: Math.max(1, Math.round(num(d.channels, 1))),
    sampleRate: num(d.sampleRate, 48000),
    simulated: d.simulated === true,
    channelNames: Array.isArray(d.channelNames) ? d.channelNames.map((n) => String(n)) : null,
  }
}

/** Inputs the bridge can open. Throws an Error with a plain-language message. */
export async function fetchBridgeDevices(signal?: AbortSignal): Promise<BridgeDeviceInfo[]> {
  const problem = localServiceProblem()
  if (problem) throw new Error(problem)
  let response: Response
  try {
    response = await fetch('/api/bridge/devices', { signal })
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err
    throw new Error(UNREACHABLE)
  }
  let body: unknown = null
  try {
    body = await response.json()
  } catch {
    // Handled below.
  }
  if (!response.ok) {
    const detail = body && typeof body === 'object' ? (body as Json).detail : null
    throw new Error(
      text(detail, response.status === 404 ? 'This version of the local service has no audio bridge. Update it and restart it.' : UNREACHABLE),
    )
  }
  const list = body && typeof body === 'object' ? (body as Json).devices : null
  return Array.isArray(list) ? list.map(toDevice).filter((d): d is BridgeDeviceInfo => d !== null) : []
}

export interface BridgeReady {
  device: BridgeDeviceInfo
  channels: number
  /** Rate of the audio sent to the page (the service converts from the device rate). */
  sampleRate: number
  deviceSampleRate: number
}

export interface BridgeClientEvents {
  ready(info: BridgeReady): void
  block(block: BridgeBlock): void
  stats(stats: { droppedSeconds: number; overflows: number }): void
  failed(message: string): void
}

export class BridgeClient {
  private readonly socket: ServiceSocket
  private readyInfo: BridgeReady | null = null
  private failed = false
  lastSeq = 0
  missedBlocks = 0

  constructor(
    private readonly events: BridgeClientEvents,
    factory: SocketFactory = defaultFactory,
  ) {
    this.socket = new ServiceSocket(
      '/api/bridge/stream',
      {
        json: (m) => this.onJson(m),
        binary: (data) => {
          if (!this.readyInfo) return
          let block: BridgeBlock
          try {
            block = decodeBridgeBlock(data)
          } catch (err) {
            this.fail(err instanceof Error ? err.message : 'The audio bridge sent unreadable audio.')
            return
          }
          if (this.lastSeq && block.seq > this.lastSeq + 1) this.missedBlocks += block.seq - this.lastSeq - 1
          this.lastSeq = block.seq
          this.events.block(block)
        },
        lost: (opened) =>
          this.fail(opened ? 'The connection to the audio bridge was lost. Press Start to try again.' : UNREACHABLE),
      },
      factory,
    )
  }

  get ready(): BridgeReady | null {
    return this.readyInfo
  }

  start(deviceId: string, channels: number, sampleRate: number): void {
    this.socket.open({ type: 'start', device: deviceId, channels, sampleRate })
  }

  stop(): void {
    this.failed = true
    this.socket.close()
  }

  private onJson(m: Json): void {
    switch (m.type) {
      case 'ready': {
        const device = toDevice(m.device)
        if (!device) {
          this.fail('The audio bridge did not say which input it opened.')
          return
        }
        this.readyInfo = {
          device,
          channels: Math.max(1, Math.round(num(m.channels, device.channels))),
          sampleRate: num(m.sampleRate, 48000),
          deviceSampleRate: num(m.deviceSampleRate, device.sampleRate),
        }
        this.events.ready(this.readyInfo)
        break
      }
      case 'stats':
        this.events.stats({ droppedSeconds: num(m.droppedSeconds), overflows: num(m.overflows) })
        break
      case 'error':
        this.fail(text(m.message, 'The audio bridge stopped because of an error.'))
        break
    }
  }

  private fail(message: string): void {
    if (this.failed) return
    this.failed = true
    this.socket.close()
    this.events.failed(message)
  }
}
