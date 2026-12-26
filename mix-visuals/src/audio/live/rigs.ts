/**
 * The three live audio graphs. None of them connects to the speakers: every
 * branch ends in analysers, so the input is analysed but never played back.
 *
 *  Mix     input ──► analyser + stereo tap                                   (one whole mix)
 *  Studio  input ──► splitter ──► per instrument: one channel or a stereo pair ──► analyser + tap
 *                             └─► per channel level meters                    (browser or bridge input)
 *  AI      input ──► stereo tap (levels now) and capture worklet ──► local service
 *          service results ──► scheduled buffers per part ──► analyser + tap  (delayed, in sync)
 */
import { ANALYSER_FFT_SIZE, configureAnalyser, createStereoBus, createStereoTap, disconnectAll, rmsAndPeakDb } from '../graph'
import type { SpectrumSource, StereoTap } from '../graph'
import type { StemDescriptor } from '../types'
import { cancelStudioFrames } from './LiveCapture'
import type { OutputChunk } from './protocol'
import { PlayoutScheduler } from './scheduler'
import { assignmentDescriptor, describeAssignmentChannels, MAX_STUDIO_PARTS, type StudioAssignment } from './studio'

export type LiveMode = 'mix' | 'ai' | 'studio'

export interface LivePart {
  desc: StemDescriptor
  analyser: AnalyserNode
  stage: StereoTap
  /** Shown in the Spectrum source list. */
  note: string
}

export interface LiveRig {
  readonly mode: LiveMode
  readonly parts: readonly LivePart[]
  /** The input as it arrives now; drives the level meters. */
  readonly inputTap: StereoTap
  /** Channels the input delivers, or null when the browser does not say. */
  readonly inputChannels: number | null
  spectrumSources(): SpectrumSource[]
  /** Level per input channel in dBFS (Studio), or null. */
  channelLevels(): number[] | null
  stats(): Record<string, number | string | null>
  dispose(): void
}

interface BuiltPart {
  part: LivePart
  feed: AudioNode
  nodes: AudioNode[]
}

/** Feature analyser and stereo tap for one part, fed by `feed`. */
function buildPart(ctx: BaseAudioContext, desc: StemDescriptor, feed: AudioNode, channels: 1 | 2, note: string): BuiltPart {
  const analyser = configureAnalyser(ctx.createAnalyser(), ANALYSER_FFT_SIZE)
  const stage = createStereoTap(ctx, channels)
  feed.connect(analyser)
  feed.connect(stage.input)
  return { part: { desc, analyser, stage, note }, feed, nodes: [feed, analyser, ...stage.nodes] }
}

/** Taps a browser input; an input of unknown width is up-mixed so a mono signal shows centred. */
function tapStream(ctx: AudioContext, source: AudioNode, channels: number | null): { tap: StereoTap; nodes: AudioNode[] } {
  const tap = createStereoTap(ctx, channels === 1 ? 1 : 2)
  if (channels === null) {
    const upmix = createStereoBus(ctx)
    source.connect(upmix)
    upmix.connect(tap.input)
    return { tap, nodes: [upmix, ...tap.nodes] }
  }
  source.connect(tap.input)
  return { tap, nodes: tap.nodes }
}

// Mix ---------------------------------------------------------------------------

export class MixRig implements LiveRig {
  readonly mode = 'mix'
  readonly parts: LivePart[]
  readonly inputTap: StereoTap
  private readonly nodes: AudioNode[]

  constructor(
    ctx: AudioContext,
    stream: MediaStream,
    readonly inputChannels: number | null,
    desc: StemDescriptor,
  ) {
    const source = ctx.createMediaStreamSource(stream)
    const analyser = configureAnalyser(ctx.createAnalyser(), ANALYSER_FFT_SIZE)
    source.connect(analyser)
    const { tap, nodes } = tapStream(ctx, source, inputChannels)
    this.inputTap = tap
    this.parts = [{ desc, analyser, stage: tap, note: 'The whole input as one mix' }]
    this.nodes = [source, analyser, ...nodes]
  }

  spectrumSources(): SpectrumSource[] {
    return [{ id: this.parts[0].desc.id, label: 'Live input', note: 'The whole input as it arrives', tap: this.inputTap }]
  }

  channelLevels(): null {
    return null
  }

  stats(): Record<string, number | string | null> {
    return {}
  }

  dispose(): void {
    disconnectAll(this.nodes)
  }
}

// Studio --------------------------------------------------------------------------

export type StudioInput =
  | { kind: 'browser'; stream: MediaStream; channels: number | null; frames?: ReadableStreamDefaultReader<AudioData> }
  | { kind: 'bridge'; channels: number; sampleRate: number }

/** Bridge audio waits this long before playing into the analysers, to absorb network jitter. */
export const BRIDGE_DELAY_SECONDS = 0.15

export class StudioRig implements LiveRig {
  readonly mode = 'studio'
  readonly source: 'browser' | 'bridge'
  readonly inputChannels: number | null
  readonly inputTap: StereoTap
  parts: LivePart[] = []
  assignments: StudioAssignment[] = []
  /** Bridge and direct browser frames use the same bounded playout clock. */
  readonly scheduler: PlayoutScheduler | null
  private readonly frames?: ReadableStreamDefaultReader<AudioData>
  private readonly ctx: AudioContext
  private readonly input: AudioNode
  private readonly splitter: ChannelSplitterNode
  private readonly meters: AnalyserNode[] = []
  private readonly meterBuf = new Float32Array(1024)
  private readonly mixBus: GainNode
  private readonly mixTap: StereoTap
  private readonly fixedNodes: AudioNode[] = []
  private partNodes: AudioNode[] = []
  private readonly playing = new Set<AudioBufferSourceNode>()
  private origin: number | null = null
  private timeline = 0
  private disposed = false
  blocks = 0

  constructor(ctx: AudioContext, input: StudioInput, assignments: StudioAssignment[]) {
    this.ctx = ctx
    this.source = input.kind
    const count = Math.min(input.channels ?? 1, MAX_STUDIO_PARTS)
    this.inputChannels = input.channels
    this.mixBus = createStereoBus(ctx)
    this.mixTap = createStereoTap(ctx, 2)
    this.mixBus.connect(this.mixTap.input)
    this.fixedNodes.push(this.mixBus, ...this.mixTap.nodes)
    if (input.kind === 'browser' && !input.frames) {
      const source = ctx.createMediaStreamSource(input.stream)
      this.input = source
      this.fixedNodes.push(source)
      if (count <= 2) {
        const { tap, nodes } = tapStream(ctx, source, count)
        this.inputTap = tap
        this.fixedNodes.push(...nodes)
      } else {
        this.inputTap = this.mixTap
      }
      this.scheduler = null
    } else {
      if (input.kind === 'browser') this.frames = input.frames
      const bus = ctx.createGain()
      bus.channelCount = count
      bus.channelCountMode = 'explicit'
      bus.channelInterpretation = 'discrete'
      this.input = bus
      this.inputTap = this.mixTap
      this.fixedNodes.push(bus)
      this.scheduler = new PlayoutScheduler(BRIDGE_DELAY_SECONDS, 1, 0.05)
    }
    this.splitter = ctx.createChannelSplitter(count)
    this.input.connect(this.splitter)
    this.fixedNodes.push(this.splitter)
    for (let ch = 0; ch < count; ch++) {
      const meter = configureAnalyser(ctx.createAnalyser(), 1024)
      this.meters.push(meter)
      this.fixedNodes.push(meter)
    }
    this.connectMeters()
    this.remap(assignments)
  }

  get channelCount(): number {
    return this.meters.length
  }

  private connectMeters(): void {
    this.meters.forEach((meter, ch) => this.splitter.connect(meter, ch))
  }

  /** Changes which channels feed which instrument, without restarting the input. */
  remap(assignments: StudioAssignment[]): void {
    disconnectAll(this.partNodes)
    this.splitter.disconnect()
    this.connectMeters()
    this.partNodes = []
    this.parts = []
    this.assignments = assignments.map((a) => ({ ...a }))
    for (const a of this.assignments) {
      let feed: AudioNode
      let channels: 1 | 2
      if (a.right === null) {
        const mono = this.ctx.createGain()
        mono.channelCount = 1
        mono.channelCountMode = 'explicit'
        this.splitter.connect(mono, a.left)
        feed = mono
        channels = 1
      } else {
        const pair = this.ctx.createChannelMerger(2)
        this.splitter.connect(pair, a.left, 0)
        this.splitter.connect(pair, a.right, 1)
        feed = pair
        channels = 2
      }
      feed.connect(this.mixBus)
      const built = buildPart(this.ctx, assignmentDescriptor(a), feed, channels, `Assigned to ${describeAssignmentChannels(a)}`)
      this.parts.push(built.part)
      this.partNodes.push(...built.nodes)
    }
  }

  async readFrames(): Promise<void> {
    if (!this.frames) return
    while (!this.disposed) {
      const { value } = await this.frames.read()
      if (!value) {
        if (this.disposed) return
        throw new Error('The browser stopped delivering audio.')
      }
      try {
        if (this.disposed) return
        if (Math.min(value.numberOfChannels, MAX_STUDIO_PARTS) !== this.channelCount)
          throw new Error('The input channel count changed. Restart Live Studio.')
        const buffer = this.ctx.createBuffer(this.channelCount, value.numberOfFrames, value.sampleRate)
        for (let ch = 0; ch < this.channelCount; ch++) {
          value.copyTo(buffer.getChannelData(ch), { planeIndex: ch, format: 'f32-planar' })
        }
        this.schedule(buffer, value.numberOfFrames / value.sampleRate)
      } finally {
        value.close()
      }
    }
  }

  /** Bridge audio: one block of every channel, in order. */
  pushBlock(channels: Float32Array[], sampleRate: number): void {
    if (this.disposed || !this.scheduler || channels.length === 0) return
    const frames = channels[0].length
    if (frames === 0) return
    const count = Math.min(channels.length, this.channelCount)
    const buffer = this.ctx.createBuffer(count, frames, sampleRate)
    for (let c = 0; c < count; c++) buffer.copyToChannel(channels[c] as Float32Array<ArrayBuffer>, c)
    this.schedule(buffer, frames / sampleRate)
  }

  private schedule(buffer: AudioBuffer, duration: number): void {
    if (!this.scheduler || this.ctx.state !== 'running') return
    const now = this.ctx.currentTime
    // A bounded source queue can lose blocks during a stall. Re-anchor after
    // a gap rather than scheduling every future block in the past.
    if (this.origin === null || Math.abs(this.origin + this.timeline - now) > 1) {
      this.origin = now
      this.timeline = 0
    }
    const placed = this.scheduler.place(this.origin, this.timeline, duration, now)
    this.timeline += duration
    this.blocks++
    if (!placed) return
    const src = this.ctx.createBufferSource()
    src.buffer = buffer
    src.connect(this.input)
    src.onended = () => {
      src.disconnect()
      this.playing.delete(src)
    }
    this.playing.add(src)
    src.start(placed.when, placed.offset)
  }

  spectrumSources(): SpectrumSource[] {
    const out: SpectrumSource[] = []
    if (this.parts.length > 1)
      out.push({ id: 'all', label: 'All instruments together', note: 'Sum of the assigned channels', tap: this.mixTap })
    for (const p of this.parts) out.push({ id: p.desc.id, label: p.desc.label, note: p.note, tap: p.stage })
    return out
  }

  channelLevels(): number[] {
    return this.meters.map((meter) => {
      meter.getFloatTimeDomainData(this.meterBuf)
      return rmsAndPeakDb(this.meterBuf, 0).rms
    })
  }

  stats(): Record<string, number | string | null> {
    const s = this.scheduler
    return {
      source: this.source,
      channels: this.channelCount,
      parts: this.parts.length,
      blocks: this.blocks,
      bufferSeconds: s ? round(s.delay) : null,
      lateBlocks: s?.lateBlocks ?? null,
      droppedBlocks: s?.droppedBlocks ?? null,
      playing: this.playing.size,
    }
  }

  dispose(): void {
    this.disposed = true
    if (this.frames) cancelStudioFrames(this.frames)
    for (const src of this.playing) {
      src.onended = null
      try {
        src.stop()
      } catch {
        // Not started yet.
      }
      src.disconnect()
    }
    this.playing.clear()
    disconnectAll(this.partNodes)
    disconnectAll(this.fixedNodes)
    this.partNodes = []
  }
}

// AI -------------------------------------------------------------------------------

const CAPTURE_PROCESSOR = `
class Mu3dCapture extends AudioWorkletProcessor {
  constructor(options) {
    super()
    this.size = options.processorOptions.blockFrames
    this.left = new Float32Array(this.size)
    this.right = new Float32Array(this.size)
    this.filled = 0
    this.start = 0
    this.running = true
    this.pending = 0
    this.skipped = 0
    this.port.onmessage = ({ data }) => {
      if (data === 'stop') this.running = false
      if (data === 'ack') this.pending--
    }
  }
  process(inputs) {
    if (!this.running) return false
    const input = inputs[0]
    const frames = input.length > 0 ? input[0].length : 128
    if (this.filled === 0) this.start = currentFrame
    if (input.length > 0) {
      this.left.set(input[0], this.filled)
      this.right.set(input.length > 1 ? input[1] : input[0], this.filled)
    } else {
      this.left.fill(0, this.filled, this.filled + frames)
      this.right.fill(0, this.filled, this.filled + frames)
    }
    this.filled += frames
    if (this.filled >= this.size) {
      if (this.pending < 8) {
        this.pending++
        this.port.postMessage({ start: this.start, left: this.left, right: this.right, skipped: this.skipped }, [this.left.buffer, this.right.buffer])
        this.left = new Float32Array(this.size)
        this.right = new Float32Array(this.size)
      } else {
        this.skipped++
      }
      this.filled = 0
    }
    return true
  }
}
registerProcessor('mu3d-capture', Mu3dCapture)
`

const workletModules = new WeakMap<BaseAudioContext, Promise<void>>()

/** Loads the capture processor once per audio context (from a Blob, so no extra file is served). */
export function loadCaptureWorklet(ctx: BaseAudioContext): Promise<void> {
  let loading = workletModules.get(ctx)
  if (!loading) {
    const url = URL.createObjectURL(new Blob([CAPTURE_PROCESSOR], { type: 'text/javascript' }))
    loading = ctx.audioWorklet.addModule(url).finally(() => URL.revokeObjectURL(url))
    loading.catch(() => workletModules.delete(ctx))
    workletModules.set(ctx, loading)
  }
  return loading
}

/** 4096 frames: about 93 ms at 44.1 kHz, about 11 blocks a second. */
export const CAPTURE_BLOCK_FRAMES = 4096

export type CaptureSink = (startFrame: number, left: Float32Array, right: Float32Array) => void

export interface AiPartSource {
  id: string
  desc: StemDescriptor
}

export class AiRig implements LiveRig {
  readonly mode = 'ai'
  readonly parts: LivePart[]
  readonly inputTap: StereoTap
  readonly scheduler: PlayoutScheduler
  private readonly ctx: AudioContext
  private readonly nodes: AudioNode[]
  private readonly capture: AudioWorkletNode
  /** Group 0 is the whole input (delayed like the parts), then one bus per part. */
  private readonly groupBuses: GainNode[]
  private readonly mixTap: StereoTap
  private readonly playing = new Set<AudioBufferSourceNode>()
  private sink: CaptureSink | null = null
  private firstFrame: number | null = null
  /** AudioContext time of the first streamed input sample. */
  private origin: number | null = null
  private disposed = false
  chunks = 0
  capturedBlocks = 0
  skippedBlocks = 0

  constructor(
    ctx: AudioContext,
    stream: MediaStream,
    readonly inputChannels: number | null,
    sources: AiPartSource[],
    delaySeconds: number,
  ) {
    this.ctx = ctx
    const source = ctx.createMediaStreamSource(stream)
    const { tap, nodes } = tapStream(ctx, source, inputChannels)
    this.inputTap = tap
    this.capture = new AudioWorkletNode(ctx, 'mu3d-capture', {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [1],
      channelCount: 2,
      channelCountMode: 'explicit',
      channelInterpretation: 'speakers',
      processorOptions: { blockFrames: CAPTURE_BLOCK_FRAMES },
    })
    // An analyser with nothing after it keeps the capture running without any connection to the speakers.
    const pull = ctx.createAnalyser()
    pull.fftSize = 32
    source.connect(this.capture)
    this.capture.connect(pull)
    this.capture.port.onmessage = (event: MessageEvent<{ start: number; left: Float32Array; right: Float32Array; skipped: number }>) => {
      this.capture.port.postMessage('ack')
      this.skippedBlocks = event.data.skipped
      this.onCaptured(event.data)
    }
    this.mixTap = createStereoTap(ctx, 2)
    const mixBus = createStereoBus(ctx)
    mixBus.connect(this.mixTap.input)
    this.groupBuses = [mixBus]
    this.nodes = [source, ...nodes, this.capture, pull, mixBus, ...this.mixTap.nodes]
    this.parts = sources.map((s) => {
      const bus = createStereoBus(ctx)
      this.groupBuses.push(bus)
      const built = buildPart(ctx, s.desc, bus, 2, 'Separated by the AI model on this computer')
      this.nodes.push(...built.nodes)
      return built.part
    })
    this.scheduler = new PlayoutScheduler(delaySeconds, 30, 0.5)
  }

  /** Starts sending input to `sink`; the separation timeline starts at the next block. */
  stream(sink: CaptureSink | null): void {
    this.sink = sink
    this.firstFrame = null
    this.origin = null
  }

  /** Seconds the parts play behind the live input. */
  get delaySeconds(): number {
    return this.scheduler.delay
  }

  private onCaptured(block: { start: number; left: Float32Array; right: Float32Array }): void {
    if (this.disposed || !this.sink) return
    if (this.firstFrame === null) {
      this.firstFrame = block.start
      this.origin = block.start / this.ctx.sampleRate
    }
    this.capturedBlocks++
    this.sink(block.start - this.firstFrame, block.left, block.right)
  }

  /** Plays one separated chunk into every part, all on the same sample. */
  pushChunk(chunk: OutputChunk, sampleRate: number): void {
    if (this.disposed || this.origin === null || chunk.frames === 0) return
    this.chunks++
    const placed = this.scheduler.place(this.origin, chunk.startSeconds, chunk.frames / sampleRate, this.ctx.currentTime)
    if (!placed) return
    chunk.groups.forEach(([left, right], g) => {
      const bus = this.groupBuses[g]
      if (!bus) return
      const buffer = this.ctx.createBuffer(2, chunk.frames, sampleRate)
      buffer.copyToChannel(left as Float32Array<ArrayBuffer>, 0)
      buffer.copyToChannel(right as Float32Array<ArrayBuffer>, 1)
      const src = this.ctx.createBufferSource()
      src.buffer = buffer
      src.connect(bus)
      src.onended = () => {
        src.disconnect()
        this.playing.delete(src)
      }
      this.playing.add(src)
      src.start(placed.when, placed.offset)
    })
  }

  spectrumSources(): SpectrumSource[] {
    return [
      { id: 'input-now', label: 'Live input (now)', note: 'As it arrives, before separation', tap: this.inputTap },
      {
        id: 'all',
        label: 'Whole input, delayed',
        note: 'The audio the AI separated, lined up with the parts',
        tap: this.mixTap,
      },
      ...this.parts.map((p) => ({ id: p.desc.id, label: p.desc.label, note: p.note, tap: p.stage })),
    ]
  }

  channelLevels(): null {
    return null
  }

  stats(): Record<string, number | string | null> {
    const s = this.scheduler
    return {
      delaySeconds: round(s.delay),
      chunks: this.chunks,
      capturedBlocks: this.capturedBlocks,
      skippedBlocks: this.skippedBlocks,
      lateChunks: s.lateBlocks,
      lateSeconds: round(s.lateSeconds),
      droppedChunks: s.droppedBlocks,
      playing: this.playing.size,
    }
  }

  dispose(): void {
    this.disposed = true
    this.sink = null
    this.capture.port.onmessage = null
    this.capture.port.postMessage('stop')
    for (const src of this.playing) {
      src.onended = null
      try {
        src.stop()
      } catch {
        // Not started yet.
      }
      src.disconnect()
    }
    this.playing.clear()
    disconnectAll(this.nodes)
  }
}

function round(v: number): number {
  return Math.round(v * 1000) / 1000
}
