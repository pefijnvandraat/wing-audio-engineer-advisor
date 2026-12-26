import { SOUNDSTAGE_FFT_SIZE } from './analysis/soundstage'

/** Analyser size behind the per-stem features (level, bands, onsets, pitch). */
export const ANALYSER_FFT_SIZE = 2048

/**
 * Stereo analysers for the Soundstage and Spectrum views, tapped before the
 * mute gain and the volume. Stereo taps get left, right and side (L-R)/2
 * analysers; mono taps only a left one.
 */
export interface StereoTap {
  channels: number
  left: AnalyserNode
  right: AnalyserNode | null
  side: AnalyserNode | null
  /** Node the source connects to. */
  input: AudioNode
  /** Every node owned by the tap, disconnected on unload. */
  nodes: AudioNode[]
}

/** One signal the Spectrum view can show: the whole mix, a stem or an assigned channel. */
export interface SpectrumSource {
  id: string
  label: string
  /** What the signal is, in plain words. */
  note: string
  tap: StereoTap
}

/** Latest live input levels in dBFS (-160 for silence). `right` is null for a mono input. */
export interface LiveLevels {
  leftDb: number
  rightDb: number | null
  peakDb: number
}

/** Samples (about 45 ms) behind the live level meters. */
export const LEVEL_SAMPLES = 2048

export function configureAnalyser(analyser: AnalyserNode, fftSize: number): AnalyserNode {
  analyser.fftSize = fftSize
  analyser.smoothingTimeConstant = 0
  analyser.minDecibels = -100
  analyser.maxDecibels = -10
  return analyser
}

export function createStereoTap(ctx: BaseAudioContext, channels: number): StereoTap {
  const left = configureAnalyser(ctx.createAnalyser(), SOUNDSTAGE_FFT_SIZE)
  if (channels < 2) return { channels: 1, left, right: null, side: null, input: left, nodes: [left] }
  const splitter = ctx.createChannelSplitter(2)
  const right = configureAnalyser(ctx.createAnalyser(), SOUNDSTAGE_FFT_SIZE)
  const side = configureAnalyser(ctx.createAnalyser(), SOUNDSTAGE_FFT_SIZE)
  const plus = ctx.createGain()
  const minus = ctx.createGain()
  plus.gain.value = 0.5
  minus.gain.value = -0.5
  splitter.connect(left, 0)
  splitter.connect(right, 1)
  splitter.connect(plus, 0)
  splitter.connect(minus, 1)
  plus.connect(side)
  minus.connect(side)
  return { channels: 2, left, right, side, input: splitter, nodes: [splitter, left, right, side, plus, minus] }
}

/** A gain node that always outputs two channels (a mono input is copied to both sides). */
export function createStereoBus(ctx: BaseAudioContext): GainNode {
  const bus = ctx.createGain()
  bus.channelCount = 2
  bus.channelCountMode = 'explicit'
  bus.channelInterpretation = 'speakers'
  return bus
}

export function rmsAndPeakDb(data: Float32Array, from: number): { rms: number; peak: number } {
  let sum = 0
  let peak = 0
  for (let i = from; i < data.length; i++) {
    const v = data[i]
    sum += v * v
    const a = Math.abs(v)
    if (a > peak) peak = a
  }
  const n = data.length - from
  const toDb = (x: number) => (x > 1e-8 ? 20 * Math.log10(x) : -160)
  return { rms: toDb(n > 0 ? Math.sqrt(sum / n) : 0), peak: toDb(peak) }
}

/** Level of a tap's latest samples. `buf` must be at least LEVEL_SAMPLES long. */
export function tapLevels(tap: StereoTap, buf: Float32Array<ArrayBuffer>): LiveLevels {
  const from = buf.length - LEVEL_SAMPLES
  tap.left.getFloatTimeDomainData(buf)
  const left = rmsAndPeakDb(buf, from)
  let right: { rms: number; peak: number } | null = null
  if (tap.right) {
    tap.right.getFloatTimeDomainData(buf)
    right = rmsAndPeakDb(buf, from)
  }
  return { leftDb: left.rms, rightDb: right ? right.rms : null, peakDb: Math.max(left.peak, right?.peak ?? -160) }
}

export function disconnectAll(nodes: Iterable<AudioNode>): void {
  for (const node of nodes) {
    try {
      node.disconnect()
    } catch {
      // Already disconnected.
    }
  }
}
