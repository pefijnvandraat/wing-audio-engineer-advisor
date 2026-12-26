import {
  ANALYSER_FFT_SIZE,
  LEVEL_SAMPLES,
  configureAnalyser,
  createStereoBus,
  createStereoTap,
  disconnectAll,
  tapLevels,
  type LiveLevels,
  type SpectrumSource,
  type StereoTap,
} from './graph'
import { SOUNDSTAGE_FFT_SIZE } from './analysis/soundstage'
import { MixRig, type LiveMode, type LiveRig } from './live/rigs'
import type { LoadedStem, StemDescriptor, StemKind } from './types'

export { ANALYSER_FFT_SIZE, createStereoTap }
export type { LiveLevels, SpectrumSource, StereoTap }

export type EngineState = 'empty' | 'ready' | 'playing' | 'paused' | 'ended' | 'live'

export interface MixSetting {
  muted: boolean
  solo: boolean
}

export interface ScheduledStart {
  id: string
  /** AudioContext time at which the source starts. */
  when: number
  /** Position in the track (seconds) the source starts from. */
  offset: number
}

export interface EngineDebugInfo {
  state: EngineState
  stemCount: number
  activeSources: number
  contextState: string
  sampleRate: number
  currentTime: number
  duration: number
  lastStart: ScheduledStart[]
  gainTargets: Record<string, number>
  /** Channels of each stem's audio (1 = mono file); the Soundstage reads stereo position only from 2. */
  channels: Record<string, number>
  /** Decoded audio buffers still in memory (drops only after the browser frees them). */
  liveBuffers: number | null
  /** The live input, when one is analysed. It is never connected to the speakers. */
  liveInput: ({ mode: LiveMode; channels: number | null; tapChannels: number; monitored: false } & Record<string, unknown>) | null
}

export interface AnalyserEntry {
  id: string
  kind: StemKind
  analyser: AnalyserNode
  stage: StereoTap
}

interface InternalStem {
  desc: StemDescriptor
  buffer: AudioBuffer
  gain: GainNode
  analyser: AnalyserNode
  stage: StereoTap
  source: AudioBufferSourceNode | null
  target: number
}

type Listener = (state: EngineState) => void

/** Scheduling look-ahead so every stem starts on exactly the same sample. */
export const START_LOOKAHEAD = 0.06

/** Effective gain of a stem given its mute/solo state. Mute always wins. */
export function mixGain(setting: MixSetting | undefined, anySolo: boolean): number {
  if (!setting) return 1
  if (setting.muted) return 0
  if (anySolo && !setting.solo) return 0
  return 1
}

/**
 * Multi-stem playback engine built on the Web Audio API.
 *
 * All stems are decoded into AudioBuffers and started with the same
 * `start(when, offset)` call, which makes them sample-accurately synchronized.
 * The AudioContext clock is the single authoritative timeline: the playback
 * position is always derived from `context.currentTime`, never from frame
 * counting, so visuals cannot drift from the audio.
 *
 * Graph per stem:  source ──► analyser            (pre-mute tap for visuals)
 *                         ├─► stereo tap          (pre-mute left/right/side analysers for the Soundstage and Spectrum)
 *                         ├─► mix bus ─► stereo tap   (all stems together, pre-mute; only with 2+ stems)
 *                         └─► stemGain ─► master ─► destination
 *
 * Live input: a LiveRig (live/rigs.ts) for Live Mix, Live Studio or Live AI.
 * It feeds analysers only and never reaches the destination, so it is not
 * played through the speakers. Its clock is the time since the input started.
 */
export class AudioEngine {
  private ctx: AudioContext | null = null
  private master: GainNode | null = null
  private stems: InternalStem[] = []
  /** Pre-mute sum of all stems for the Spectrum view (2+ stems only). */
  private mixBus: GainNode | null = null
  private mixTap: StereoTap | null = null
  private live: LiveRig | null = null
  private readonly levelBuffer = new Float32Array(Math.max(SOUNDSTAGE_FFT_SIZE, LEVEL_SAMPLES))
  private liveStartCtxTime = 0
  private state: EngineState = 'empty'
  private startCtxTime = 0
  private startOffset = 0
  private pausedAt = 0
  private durationSec = 0
  private volume = 0.8
  private readonly mix = new Map<string, MixSetting>()
  private readonly listeners = new Set<Listener>()
  private lastStart: ScheduledStart[] = []
  private playToken = 0
  private seeks = 0
  private liveBuffers = 0
  private readonly tracked = new WeakSet<AudioBuffer>()
  private readonly finalizer =
    typeof FinalizationRegistry === 'undefined'
      ? null
      : new FinalizationRegistry<number>(() => {
          this.liveBuffers--
        })

  constructor(
    private readonly contextFactory: () => AudioContext = () => new AudioContext({ latencyHint: 'interactive' }),
  ) {}

  /** Lazily created so the context is only made after a user gesture. */
  get context(): AudioContext {
    if (!this.ctx) {
      this.ctx = this.contextFactory()
      this.master = this.ctx.createGain()
      this.master.gain.value = this.volume
      this.master.connect(this.ctx.destination)
    }
    return this.ctx
  }

  get hasContext(): boolean {
    return this.ctx !== null
  }

  get duration(): number {
    return this.durationSec
  }

  getState(): EngineState {
    return this.state
  }

  /** Changes on every seek and restart, so time-based views know their history no longer follows on. */
  get seekCount(): number {
    return this.seeks
  }

  on(listener: Listener): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  async decode(data: ArrayBuffer): Promise<AudioBuffer> {
    return this.context.decodeAudioData(data)
  }

  createBuffer(channels: Float32Array[], sampleRate: number): AudioBuffer {
    const buffer = this.context.createBuffer(channels.length, channels[0].length, sampleRate)
    channels.forEach((data, i) => buffer.copyToChannel(data as Float32Array<ArrayBuffer>, i))
    return buffer
  }

  /** Replaces the current track. Previous nodes and buffers are released. */
  load(stems: LoadedStem[]): void {
    this.unload()
    if (stems.length === 0) return
    const ctx = this.context
    for (const s of stems) {
      this.track(s.buffer)
      const gain = ctx.createGain()
      gain.connect(this.master as GainNode)
      const analyser = configureAnalyser(ctx.createAnalyser(), ANALYSER_FFT_SIZE)
      this.stems.push({
        desc: { id: s.id, kind: s.kind, label: s.label },
        buffer: s.buffer,
        gain,
        analyser,
        stage: createStereoTap(ctx, s.buffer.numberOfChannels >= 2 ? 2 : 1),
        source: null,
        target: 1,
      })
      this.mix.set(s.id, { muted: false, solo: false })
    }
    if (this.stems.length > 1) {
      this.mixBus = createStereoBus(ctx)
      this.mixTap = createStereoTap(ctx, 2)
      this.mixBus.connect(this.mixTap.input)
    }
    this.durationSec = Math.max(...stems.map((s) => s.buffer.duration))
    this.pausedAt = 0
    this.startOffset = 0
    this.applyGains(true)
    this.setState('ready')
  }

  unload(): void {
    this.stopSources()
    for (const s of this.stems) {
      s.gain.disconnect()
      s.analyser.disconnect()
      for (const node of s.stage.nodes) node.disconnect()
    }
    this.stems = []
    if (this.mixBus) disconnectAll([this.mixBus, ...(this.mixTap?.nodes ?? [])])
    this.mixBus = null
    this.mixTap = null
    this.releaseLive()
    this.mix.clear()
    this.durationSec = 0
    this.pausedAt = 0
    this.startOffset = 0
    this.lastStart = []
    if (this.state !== 'empty') this.setState('empty')
  }

  /**
   * Replaces the current track with a live input analysed as one whole mix
   * (Live Mix). `channels` is what the browser reports; when it is unknown the
   * input is up-mixed so a mono signal shows as centred instead of hard left.
   * Stopping the stream's tracks is the caller's job.
   */
  loadLive(stream: MediaStream, channels: number | null, desc: StemDescriptor): void {
    this.unload()
    this.installLive(new MixRig(this.context, stream, channels, desc))
  }

  /** Replaces the current track (or live input) with a live graph built on `this.context`. */
  loadLiveRig(rig: LiveRig): void {
    if (this.live === rig) return
    this.unload()
    this.installLive(rig)
  }

  private installLive(rig: LiveRig): void {
    this.live = rig
    this.liveStartCtxTime = this.context.currentTime
    this.setState('live')
  }

  get isLive(): boolean {
    return this.live !== null
  }

  get liveRig(): LiveRig | null {
    return this.live
  }

  /** Current live input levels from the input tap, or null when nothing live is loaded. */
  liveLevels(): LiveLevels | null {
    return this.live ? tapLevels(this.live.inputTap, this.levelBuffer) : null
  }

  /** Level per input channel (Live Studio), or null. */
  channelLevels(): number[] | null {
    return this.live?.channelLevels() ?? null
  }

  /** Raw peak level of each live part, measured like liveLevels(), so input and parts can be timed against each other. */
  partLevels(): Record<string, number> | null {
    if (!this.live) return null
    const out: Record<string, number> = {}
    for (const p of this.live.parts) out[p.desc.id] = tapLevels(p.stage, this.levelBuffer).peakDb
    return out
  }

  /** Signals the Spectrum view can show: all parts together first, then each part. */
  spectrumSources(): SpectrumSource[] {
    if (this.live) return this.live.spectrumSources()
    const out: SpectrumSource[] = []
    if (this.mixTap)
      out.push({ id: 'all', label: 'All parts together', note: 'Sum of every part, before mute, solo and volume', tap: this.mixTap })
    for (const s of this.stems)
      out.push({ id: s.desc.id, label: s.desc.label, note: 'Before mute, solo and volume', tap: s.stage })
    return out
  }

  private releaseLive(): void {
    const live = this.live
    if (!live) return
    this.live = null
    live.dispose()
  }

  get analysers(): AnalyserEntry[] {
    const entries = this.stems.map((s) => ({ id: s.desc.id, kind: s.desc.kind, analyser: s.analyser, stage: s.stage }))
    for (const p of this.live?.parts ?? []) entries.push({ id: p.desc.id, kind: p.desc.kind, analyser: p.analyser, stage: p.stage })
    return entries
  }

  get stemDescriptors(): StemDescriptor[] {
    const descs = this.stems.map((s) => s.desc)
    for (const p of this.live?.parts ?? []) descs.push(p.desc)
    return descs
  }

  async play(): Promise<void> {
    if (this.state === 'empty' || this.state === 'playing' || this.state === 'live') return
    const ctx = this.context
    if (ctx.state !== 'running') await ctx.resume()
    // The track may have been unloaded or started elsewhere while resuming.
    const after = this.getState()
    if (after === 'empty' || after === 'playing' || after === 'live') return
    if (this.state === 'ended' || this.pausedAt >= this.durationSec - 0.01) this.pausedAt = 0
    this.startSources(this.pausedAt)
    this.setState('playing')
  }

  pause(): void {
    if (this.state !== 'playing') return
    this.pausedAt = this.getCurrentTime()
    this.stopSources()
    this.setState('paused')
  }

  async togglePlay(): Promise<void> {
    if (this.state === 'playing') this.pause()
    else await this.play()
  }

  seek(time: number): void {
    if (this.state === 'empty' || this.state === 'live') return
    const t = Math.min(Math.max(time, 0), this.durationSec)
    this.seeks++
    if (this.state === 'playing') {
      this.stopSources()
      this.startSources(t)
    } else {
      this.pausedAt = t
      if (this.state === 'ended') this.setState('paused')
    }
  }

  async restart(): Promise<void> {
    if (this.state === 'empty' || this.state === 'live') return
    this.seek(0)
    if (this.state !== 'playing') await this.play()
  }

  setVolume(volume: number): void {
    this.volume = Math.min(Math.max(volume, 0), 1)
    if (this.master && this.ctx) this.master.gain.setTargetAtTime(this.volume, this.ctx.currentTime, 0.02)
  }

  getVolume(): number {
    return this.volume
  }

  setMix(settings: Record<string, MixSetting>): void {
    for (const [id, setting] of Object.entries(settings)) {
      if (this.mix.has(id)) this.mix.set(id, { muted: setting.muted, solo: setting.solo })
    }
    this.applyGains(false)
  }

  /** Authoritative playback position in seconds, derived from the audio clock. For live input: time since it started. */
  getCurrentTime(): number {
    if (this.state === 'live' && this.ctx) return Math.max(0, this.ctx.currentTime - this.liveStartCtxTime)
    if (this.state === 'playing' && this.ctx) {
      const elapsed = Math.max(0, this.ctx.currentTime - this.startCtxTime)
      return Math.min(this.startOffset + elapsed, this.durationSec)
    }
    return this.pausedAt
  }

  debugInfo(): EngineDebugInfo {
    const gainTargets: Record<string, number> = {}
    const channels: Record<string, number> = {}
    for (const s of this.stems) {
      gainTargets[s.desc.id] = s.target
      channels[s.desc.id] = s.stage.channels
    }
    const live = this.live
    if (live) for (const p of live.parts) channels[p.desc.id] = p.stage.channels
    return {
      state: this.state,
      stemCount: this.stems.length + (live?.parts.length ?? 0),
      activeSources: this.stems.filter((s) => s.source !== null).length,
      contextState: this.ctx?.state ?? 'none',
      sampleRate: this.ctx?.sampleRate ?? 0,
      currentTime: this.getCurrentTime(),
      duration: this.durationSec,
      lastStart: this.lastStart.map((s) => ({ ...s })),
      gainTargets,
      channels,
      liveBuffers: this.finalizer ? this.liveBuffers : null,
      liveInput: live
        ? { mode: live.mode, channels: live.inputChannels, tapChannels: live.inputTap.channels, monitored: false, ...live.stats() }
        : null,
    }
  }

  private track(buffer: AudioBuffer): void {
    if (!this.finalizer || typeof buffer !== 'object' || this.tracked.has(buffer)) return
    this.tracked.add(buffer)
    this.liveBuffers++
    this.finalizer.register(buffer, 0)
  }

  async dispose(): Promise<void> {
    this.unload()
    this.listeners.clear()
    if (this.ctx) {
      const ctx = this.ctx
      this.ctx = null
      this.master = null
      await ctx.close()
    }
  }

  private applyGains(immediate: boolean): void {
    let anySolo = false
    for (const m of this.mix.values()) if (m.solo) anySolo = true
    const now = this.ctx?.currentTime ?? 0
    for (const s of this.stems) {
      s.target = mixGain(this.mix.get(s.desc.id), anySolo)
      if (immediate) s.gain.gain.value = s.target
      else s.gain.gain.setTargetAtTime(s.target, now, 0.015)
    }
  }

  private startSources(offset: number): void {
    const ctx = this.context
    const when = ctx.currentTime + START_LOOKAHEAD
    const token = ++this.playToken
    this.lastStart = []
    let longest: InternalStem | null = null
    for (const s of this.stems) {
      const source = ctx.createBufferSource()
      source.buffer = s.buffer
      source.connect(s.analyser)
      source.connect(s.stage.input)
      if (this.mixBus) source.connect(this.mixBus)
      source.connect(s.gain)
      source.start(when, Math.min(offset, s.buffer.duration))
      s.source = source
      this.lastStart.push({ id: s.desc.id, when, offset })
      if (!longest || s.buffer.duration > longest.buffer.duration) longest = s
    }
    if (longest?.source) {
      longest.source.onended = () => {
        if (token !== this.playToken || this.state !== 'playing') return
        this.stopSources()
        this.pausedAt = this.durationSec
        this.setState('ended')
      }
    }
    this.startCtxTime = when
    this.startOffset = offset
  }

  private stopSources(): void {
    this.playToken++
    for (const s of this.stems) {
      const source = s.source
      if (!source) continue
      source.onended = null
      try {
        source.stop()
      } catch {
        // Source was never started or already stopped.
      }
      source.disconnect()
      s.source = null
    }
  }

  private setState(state: EngineState): void {
    this.state = state
    for (const l of this.listeners) l(state)
  }
}
