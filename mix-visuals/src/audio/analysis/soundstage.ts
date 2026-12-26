import type { StemKind } from '../types'
import { clamp01, dbToUnit, follow, sensitivityToDb, smoothingCoefficient } from './dsp'
import { GATE_DB, LEVEL_CEIL_DB, LEVEL_FLOOR_DB } from './FeatureExtractor'

/**
 * Stereo soundstage analysis for one stem.
 *
 * Measured directly from the left, right and side (L-R) spectra:
 * - loudness per log-spaced frequency band (20 Hz up to 22 kHz or Nyquist),
 * - left/right position (pan) per band and overall,
 * - stereo width per band, from the left/right correlation (independent of pan).
 *
 * Estimated, never measured: front-to-back depth. A finished stereo file does
 * not contain the original reverb or dry/wet settings, so depth combines cues
 * that usually go with distance or reverb. Each cue is used only when there is
 * enough evidence for it:
 * - diffuseness: how unrelated left and right are (reverb, but also wide recordings),
 * - reverb build-up: whether note starts are more related than the sound on
 *   average (direct sound arrives first, reverb builds after it),
 * - fade speed: how quickly the sound fades after a note starts.
 */

export const SOUNDSTAGE_FFT_SIZE = 8192
export const SOUNDSTAGE_BANDS = 28
export const STAGE_MIN_HZ = 20
export const STAGE_MAX_HZ = 22000
/** Shortest time between two soundstage analysis steps, in seconds. */
export const SOUNDSTAGE_STEP = 1 / 30
/** Default response time (seconds) for position, width and frequency smoothing. */
export const DEFAULT_STAGE_RESPONSE = 0.6
/** dB range (summed band power) mapped onto band energy 0..1. */
export const STAGE_FLOOR_DB = -92
export const STAGE_CEIL_DB = -28

/** Time constant (seconds) of the slow accumulators behind the depth cues. */
const EVIDENCE_TAU = 5
/** Time constant (seconds) of the depth value itself. */
const DEPTH_SMOOTHING = 1.5
const ATTACK_WINDOW = 0.07
const DECAY_START = 0.15
const DECAY_END = 0.6
const DECAY_HISTORY = 24
/** Note starts (or measured fades) needed before a note-based cue is used. */
export const MIN_EVIDENCE_NOTES = 3
/** Seconds of audible sound needed before stereo cues are used. */
export const MIN_STEREO_SECONDS = 1.5
const LEVEL_WINDOW = 2048
/** Fade rates (dB per second) mapped onto the fade cue: fast = front, slow = back. */
const FAST_FADE_DB_S = 80
const SLOW_FADE_DB_S = 15
/** A note must fall at least this far (dB) after its start before its fade rate counts. */
const MIN_FADE_DB = 10

export type StereoEvidence = 'stereo' | 'mono-file' | 'identical' | 'waiting'
export type DepthConfidence = 'none' | 'low' | 'medium'

export interface DepthCues {
  /** 0 (left and right fully related) .. 1 (unrelated), loudness-weighted over bands. */
  diffuse: number | null
  /** 0 .. 1: how much more related note starts are than the sound on average. */
  buildUp: number | null
  /** 0 (fast fade) .. 1 (slow fade), from the median fade rate after note starts. */
  decay: number | null
}

export const DEPTH_CUE_WEIGHTS: Readonly<Record<keyof DepthCues, number>> = { diffuse: 0.45, buildUp: 0.35, decay: 0.2 }

/** Soundstage features of one stem. Mutated in place, like {@link AudioFeatures}. */
export interface SoundstageFeatures {
  kind: StemKind
  /** Channels in the decoded audio (1 = mono file). */
  channels: number
  evidence: StereoEvidence
  /** Per band: loudness 0..1. */
  energy: Float32Array
  /** Per band: position -1 (left) .. 0 (centre) .. +1 (right). */
  pan: Float32Array
  /** Per band: width 0 (point-like) .. 1 (left and right unrelated). */
  width: Float32Array
  /** Overall loudness 0..1 and dBFS of the recent samples. */
  level: number
  levelDb: number
  /** Overall position, power-weighted over all bands. */
  centerPan: number
  /** Overall width and the left/right correlation it is derived from. */
  overallWidth: number
  correlation: number
  /** Power-weighted log-mean frequency, and the range of bands within 20 dB of the loudest band. */
  centerHz: number
  lowHz: number
  highHz: number
  /** Depth estimate 0 (front, direct) .. 1 (back, diffuse). Only meaningful when confidence is not 'none'. */
  depth: number
  depthConfidence: DepthConfidence
  cues: DepthCues
  /** Evidence counts behind the note-based cues. */
  attackNotes: number
  decayNotes: number
  /** Seconds of audible sound analysed so far. */
  audibleTime: number
  /** True when left and right are mostly in opposite phase (overall correlation below -0.1). */
  phaseWarning: boolean
}

export interface SoundstageBandLayout {
  count: number
  topHz: number
  lowHz: Float32Array
  highHz: Float32Array
  centerHz: Float32Array
  firstBin: Int32Array
  lastBin: Int32Array
  /** Per band, the share (0..1) of each bin firstBin..lastBin that falls inside the band; starts at weightOffset[b]. */
  weightOffset: Int32Array
  weights: Float32Array
}

/** Highest frequency shown: 22 kHz, or the Nyquist frequency when the sample rate is lower. */
export function stageTopHz(sampleRate: number): number {
  return Math.min(STAGE_MAX_HZ, sampleRate / 2)
}

/** Position 0..1 of a frequency on the stage's logarithmic height axis. */
export function hzToStageUnit(hz: number, topHz: number): number {
  return clamp01(Math.log(Math.max(hz, STAGE_MIN_HZ) / STAGE_MIN_HZ) / Math.log(topHz / STAGE_MIN_HZ))
}

/**
 * Logarithmically spaced bands from 20 Hz to {@link stageTopHz}. Each FFT bin
 * covers half a bin spacing on either side of its centre and is shared between
 * the bands it overlaps, so narrow low bands are not empty or counted twice.
 */
export function buildStageBands(sampleRate: number, fftSize: number, count = SOUNDSTAGE_BANDS): SoundstageBandLayout {
  const topHz = stageTopHz(sampleRate)
  const binHz = sampleRate / fftSize
  const maxBin = fftSize / 2 - 1
  const lowHz = new Float32Array(count)
  const highHz = new Float32Array(count)
  const centerHz = new Float32Array(count)
  const firstBin = new Int32Array(count)
  const lastBin = new Int32Array(count)
  const weightOffset = new Int32Array(count)
  const weights: number[] = []
  const ratio = topHz / STAGE_MIN_HZ
  for (let b = 0; b < count; b++) {
    const lo = STAGE_MIN_HZ * Math.pow(ratio, b / count)
    const hi = STAGE_MIN_HZ * Math.pow(ratio, (b + 1) / count)
    lowHz[b] = lo
    highHz[b] = hi
    centerHz[b] = Math.sqrt(lo * hi)
    const first = Math.min(maxBin, Math.max(1, Math.round(lo / binHz)))
    const last = Math.min(maxBin, Math.max(first, Math.round(hi / binHz)))
    firstBin[b] = first
    lastBin[b] = last
    weightOffset[b] = weights.length
    for (let k = first; k <= last; k++) {
      const overlap = Math.min(hi, (k + 0.5) * binHz) - Math.max(lo, (k - 0.5) * binHz)
      weights.push(Math.max(0, overlap) / binHz)
    }
  }
  return { count, topHz, lowHz, highHz, centerHz, firstBin, lastBin, weightOffset, weights: Float32Array.from(weights) }
}

export function createSoundstageFeatures(kind: StemKind, channels: number, bands = SOUNDSTAGE_BANDS): SoundstageFeatures {
  return {
    kind,
    channels,
    evidence: channels < 2 ? 'mono-file' : 'waiting',
    energy: new Float32Array(bands),
    pan: new Float32Array(bands),
    width: new Float32Array(bands),
    level: 0,
    levelDb: -160,
    centerPan: 0,
    overallWidth: 0,
    correlation: 1,
    centerHz: 0,
    lowHz: 0,
    highHz: 0,
    depth: 0.5,
    depthConfidence: 'none',
    cues: { diffuse: null, buildUp: null, decay: null },
    attackNotes: 0,
    decayNotes: 0,
    audibleTime: 0,
    phaseWarning: false,
  }
}

/**
 * One analysis frame: AnalyserNode-style dB spectra and time-domain samples.
 * Mono stems pass only the left data.
 */
export interface StereoFrame {
  leftDb: Float32Array
  rightDb: Float32Array | null
  /** Spectrum of the side signal (L - R) / 2. */
  sideDb: Float32Array | null
  leftTime: Float32Array
  rightTime: Float32Array | null
  /** Time-domain side signal (L - R) / 2. */
  sideTime: Float32Array | null
}

/**
 * Note-start information from the stem's main feature extractor. A changed
 * count marks a new note, so a note that started between two (throttled)
 * soundstage steps is not missed.
 */
export interface OnsetInfo {
  onsetCount: number
  timeSinceOnset: number
}

export interface StageOptions {
  sensitivity: number
  /** Response time in seconds for position, width and loudness smoothing. */
  response: number
}

const DB_TO_POWER = Math.LN10 / 10
const PAN_SCALE = 4 / Math.PI
const TINY = 1e-14

function dbPower(db: number): number {
  return db > -200 ? Math.exp(db * DB_TO_POWER) : 0
}

/** Pan from left and right power: the constant-power pan-law angle mapped onto -1..+1. */
export function panFromPower(left: number, right: number): number {
  if (left + right <= TINY) return 0
  return PAN_SCALE * Math.atan2(Math.sqrt(right), Math.sqrt(left)) - 1
}

/** Left/right correlation from summed powers and the summed real cross-term. */
export function correlationFrom(left: number, right: number, cross: number): number {
  const hi = Math.max(left, right)
  if (hi <= TINY) return 1
  // Sound in only one channel is a point source, however far it is panned.
  if (Math.min(left, right) < hi * 1e-4) return 1
  return Math.max(-1, Math.min(1, cross / Math.sqrt(left * right)))
}

/** Weighted mean of the available depth cues; null when there is no evidence at all. */
export function combineDepthCues(cues: DepthCues): { value: number; count: number } | null {
  let sum = 0
  let weight = 0
  let count = 0
  for (const key of Object.keys(DEPTH_CUE_WEIGHTS) as (keyof DepthCues)[]) {
    const v = cues[key]
    if (v === null) continue
    sum += v * DEPTH_CUE_WEIGHTS[key]
    weight += DEPTH_CUE_WEIGHTS[key]
    count++
  }
  return count === 0 ? null : { value: sum / weight, count }
}

/** Stems that hold several instruments: their placement is an average, so depth confidence stays low. */
export const MIXTURE_KINDS: ReadonlySet<StemKind> = new Set<StemKind>(['other', 'mix'])

interface Moments {
  ll: number
  rr: number
  lr: number
}

export class StereoFieldExtractor {
  readonly features: SoundstageFeatures
  readonly layout: SoundstageBandLayout
  /** Band powers smoothed with the response time (position and width). */
  private readonly sL: Float64Array
  private readonly sR: Float64Array
  private readonly sX: Float64Array
  /** Band powers smoothed slowly over audible frames only (diffuseness). */
  private readonly dL: Float64Array
  private readonly dR: Float64Array
  private readonly dX: Float64Array
  private readonly decayRates = new Float32Array(DECAY_HISTORY)
  private readonly sortScratch = new Float32Array(DECAY_HISTORY)
  private readonly attack: Moments = { ll: 0, rr: 0, lr: 0 }
  private readonly all: Moments = { ll: 0, rr: 0, lr: 0 }
  private decayCount = 0
  private identicalTime = 0
  private onsetSerial = 0
  private lastOnsetCount = 0
  private attackSerial = -1
  private peakDb = -160
  private lowestDb = -160
  private fadeBroken = false
  private pendingRate: number | null = null
  private depthStarted = false

  constructor(
    readonly sampleRate: number,
    readonly fftSize: number,
    readonly channels: number,
    readonly kind: StemKind,
    bands = SOUNDSTAGE_BANDS,
  ) {
    this.layout = buildStageBands(sampleRate, fftSize, bands)
    this.features = createSoundstageFeatures(kind, channels, bands)
    this.sL = new Float64Array(bands)
    this.sR = new Float64Array(bands)
    this.sX = new Float64Array(bands)
    this.dL = new Float64Array(bands)
    this.dR = new Float64Array(bands)
    this.dX = new Float64Array(bands)
  }

  get isStereo(): boolean {
    return this.channels >= 2
  }

  /** Clears all evidence, for example after a seek. */
  reset(): void {
    Object.assign(this.features, createSoundstageFeatures(this.kind, this.channels, this.layout.count))
    for (const a of [this.sL, this.sR, this.sX, this.dL, this.dR, this.dX]) a.fill(0)
    for (const m of [this.attack, this.all]) m.ll = m.rr = m.lr = 0
    this.decayRates.fill(0)
    this.decayCount = 0
    this.identicalTime = 0
    this.onsetSerial = 0
    this.lastOnsetCount = 0
    this.attackSerial = -1
    this.peakDb = -160
    this.lowestDb = -160
    this.fadeBroken = false
    this.pendingRate = null
    this.depthStarted = false
  }

  process(frame: StereoFrame, dt: number, onset: OnsetInfo, options: StageOptions): SoundstageFeatures {
    const f = this.features
    const stereo =
      this.isStereo && frame.rightDb !== null && frame.sideDb !== null && frame.rightTime !== null && frame.sideTime !== null
    const sens = sensitivityToDb(options.sensitivity)

    const n = frame.leftTime.length
    const recent = timeMoments(frame, stereo, Math.min(n, LEVEL_WINDOW))
    const power = (recent.ll + recent.rr) / 2
    const levelDb = power > 0 ? 10 * Math.log10(power) : -160
    const audible = levelDb > GATE_DB
    f.levelDb = levelDb
    f.level = follow(f.level, dbToUnit(levelDb + sens, LEVEL_FLOOR_DB, LEVEL_CEIL_DB), dt, 0.03, 0.3)

    if (audible) {
      f.audibleTime += dt
      if (stereo) {
        const sideShare = (recent.ll + recent.rr - 2 * recent.lr) / (recent.ll + recent.rr)
        if (sideShare < 1e-5) this.identicalTime += dt
        accumulate(this.all, recent, smoothingCoefficient(dt, EVIDENCE_TAU))
      }
    }
    if (!stereo) f.evidence = 'mono-file'
    else if (f.audibleTime < 0.5) f.evidence = 'waiting'
    else f.evidence = this.identicalTime >= 0.95 * f.audibleTime ? 'identical' : 'stereo'

    this.processBands(frame, stereo, dt, sens, options.response, audible)
    this.processNotes(frame, stereo, onset, levelDb, audible)
    this.updateDepth(dt)
    return f
  }

  private processBands(frame: StereoFrame, stereo: boolean, dt: number, sens: number, response: number, audible: boolean): void {
    const f = this.features
    const L = this.layout
    const k = smoothingCoefficient(dt, Math.max(0.05, response))
    const kd = audible ? smoothingCoefficient(dt, EVIDENCE_TAU) : 0
    const release = Math.max(0.12, response * 0.5)
    let totL = 0
    let totR = 0
    let totX = 0
    let logSum = 0
    let weightSum = 0
    let maxPower = 0
    for (let b = 0; b < L.count; b++) {
      let pl = 0
      let pr = 0
      let ps = 0
      const first = L.firstBin[b]
      const wo = L.weightOffset[b] - first
      for (let i = first; i <= L.lastBin[b]; i++) {
        const w = L.weights[wo + i]
        if (w <= 0) continue
        pl += w * dbPower(frame.leftDb[i])
        if (stereo) {
          pr += w * dbPower((frame.rightDb as Float32Array)[i])
          ps += w * dbPower((frame.sideDb as Float32Array)[i])
        }
      }
      if (!stereo) pr = pl
      // With S = (L - R) / 2: |S|^2 = (|L|^2 + |R|^2 - 2 Re(L R*)) / 4.
      const cross = stereo ? (pl + pr) / 2 - 2 * ps : pl
      this.sL[b] += (pl - this.sL[b]) * k
      this.sR[b] += (pr - this.sR[b]) * k
      this.sX[b] += (cross - this.sX[b]) * k
      this.dL[b] += (pl - this.dL[b]) * kd
      this.dR[b] += (pr - this.dR[b]) * kd
      this.dX[b] += (cross - this.dX[b]) * kd

      const mean = (pl + pr) / 2
      const db = mean > 0 ? 10 * Math.log10(mean) : -160
      f.energy[b] = follow(f.energy[b], dbToUnit(db + sens, STAGE_FLOOR_DB, STAGE_CEIL_DB), dt, 0.03, release)

      const sl = this.sL[b]
      const sr = this.sR[b]
      if (sl + sr > TINY) {
        f.pan[b] = panFromPower(sl, sr)
        f.width[b] = clamp01(1 - correlationFrom(sl, sr, this.sX[b]))
      }
      totL += sl
      totR += sr
      totX += this.sX[b]
      const p = (sl + sr) / 2
      if (p > maxPower) maxPower = p
      logSum += p * Math.log(L.centerHz[b])
      weightSum += p
    }

    if (weightSum > TINY) {
      f.centerPan = panFromPower(totL, totR)
      f.correlation = correlationFrom(totL, totR, totX)
      f.overallWidth = clamp01(1 - f.correlation)
      f.phaseWarning = f.correlation < -0.1
      f.centerHz = Math.exp(logSum / weightSum)
      let lo = -1
      let hi = -1
      for (let b = 0; b < L.count; b++) {
        if ((this.sL[b] + this.sR[b]) / 2 >= maxPower * 0.01) {
          if (lo < 0) lo = b
          hi = b
        }
      }
      f.lowHz = lo >= 0 ? L.lowHz[lo] : 0
      f.highHz = hi >= 0 ? L.highHz[hi] : 0
    }
  }

  private processNotes(frame: StereoFrame, stereo: boolean, onset: OnsetInfo, levelDb: number, audible: boolean): void {
    const f = this.features
    const tso = onset.timeSinceOnset
    const isNew = onset.onsetCount !== this.lastOnsetCount
    this.lastOnsetCount = onset.onsetCount

    if (isNew) {
      this.commitDecay()
      this.onsetSerial++
      this.peakDb = levelDb
      this.lowestDb = levelDb
      this.fadeBroken = false
    } else if (tso <= 0.1) {
      this.peakDb = Math.max(this.peakDb, levelDb)
      this.lowestDb = this.peakDb
    }

    if (stereo && audible && this.onsetSerial > 0 && tso <= ATTACK_WINDOW) {
      // Only the samples since the note started (plus detection delay), so the previous note's tail is mostly left out.
      const count = Math.min(frame.leftTime.length, Math.max(512, Math.round((tso + 0.03) * this.sampleRate)))
      const m = timeMoments(frame, true, count)
      const first = this.attackSerial !== this.onsetSerial
      accumulate(this.attack, m, first && f.attackNotes === 0 ? 1 : first ? 0.15 : 0.05)
      if (first) {
        this.attackSerial = this.onsetSerial
        f.attackNotes++
      }
    }

    if (this.onsetSerial > 0 && !isNew && tso > 0.1 && tso <= DECAY_END && !this.fadeBroken) {
      // A rise during the fade means a new (undetected) note or a held, swelling sound: not a fade.
      if (levelDb > this.lowestDb + 3) {
        this.fadeBroken = true
        this.pendingRate = null
      } else {
        this.lowestDb = Math.min(this.lowestDb, levelDb)
        // Held notes are not fades either: only a clear drop says something about how the sound dies away.
        const drop = this.peakDb - levelDb
        if (tso >= DECAY_START && drop >= MIN_FADE_DB && this.peakDb > GATE_DB) this.pendingRate = drop / tso
      }
    } else if (tso > DECAY_END) {
      this.commitDecay()
    }
  }

  private commitDecay(): void {
    if (this.pendingRate === null) return
    this.decayRates[this.decayCount % DECAY_HISTORY] = this.pendingRate
    this.decayCount++
    this.features.decayNotes = Math.min(this.decayCount, DECAY_HISTORY)
    this.pendingRate = null
  }

  private updateDepth(dt: number): void {
    const f = this.features
    const stereoOk = f.evidence === 'stereo' && f.audibleTime >= MIN_STEREO_SECONDS

    f.cues.diffuse = stereoOk ? this.diffuseness() : null
    if (stereoOk && f.attackNotes >= MIN_EVIDENCE_NOTES) {
      const atStart = correlationFrom(this.attack.ll, this.attack.rr, this.attack.lr)
      const overall = correlationFrom(this.all.ll, this.all.rr, this.all.lr)
      f.cues.buildUp = clamp01((atStart - overall) / 0.3)
    } else {
      f.cues.buildUp = null
    }
    if (f.decayNotes >= MIN_EVIDENCE_NOTES) {
      const rate = median(this.decayRates, f.decayNotes, this.sortScratch)
      f.cues.decay = clamp01((FAST_FADE_DB_S - rate) / (FAST_FADE_DB_S - SLOW_FADE_DB_S))
    } else {
      f.cues.decay = null
    }

    const combined = combineDepthCues(f.cues)
    if (!combined) {
      f.depthConfidence = 'none'
      return
    }
    f.depthConfidence = combined.count >= 2 && stereoOk && !MIXTURE_KINDS.has(this.kind) ? 'medium' : 'low'
    if (!this.depthStarted) {
      f.depth = combined.value
      this.depthStarted = true
    } else {
      f.depth = follow(f.depth, combined.value, dt, DEPTH_SMOOTHING, DEPTH_SMOOTHING)
    }
  }

  /** Loudness-weighted mean of (1 - correlation) over the bands that carry sound. */
  private diffuseness(): number {
    const L = this.layout
    let max = 0
    for (let b = 0; b < L.count; b++) max = Math.max(max, this.dL[b] + this.dR[b])
    if (max <= TINY) return 0
    let sum = 0
    let weight = 0
    for (let b = 0; b < L.count; b++) {
      const p = this.dL[b] + this.dR[b]
      if (p < max * 1e-3) continue
      // Weight on a dB scale, so quieter but clearly audible bands still count.
      const w = 1 + Math.log10(p / max) / 3
      sum += w * clamp01(1 - correlationFrom(this.dL[b], this.dR[b], this.dX[b]))
      weight += w
    }
    return weight > 0 ? clamp01(sum / weight / 0.8) : 0
  }
}

const momentsScratch: Moments = { ll: 0, rr: 0, lr: 0 }

function meanSquare(x: Float32Array, start: number): number {
  let s = 0
  for (let i = start; i < x.length; i++) s += x[i] * x[i]
  return s / Math.max(1, x.length - start)
}

/**
 * Mean left/right powers and cross-term over the last `count` samples. The
 * cross-term comes from the side signal S = (L - R) / 2, which the audio graph
 * computes exactly: Re(L R) = (|L|^2 + |R|^2) / 2 - 2 |S|^2. Only powers are
 * compared, so the answer stays right when the separate analysers are read a
 * render quantum apart.
 */
function timeMoments(frame: StereoFrame, stereo: boolean, count: number): Moments {
  const start = Math.max(0, frame.leftTime.length - count)
  const ll = meanSquare(frame.leftTime, start)
  if (!stereo || !frame.rightTime || !frame.sideTime) {
    momentsScratch.ll = momentsScratch.rr = momentsScratch.lr = ll
    return momentsScratch
  }
  const rr = meanSquare(frame.rightTime, Math.max(0, frame.rightTime.length - count))
  const ss = meanSquare(frame.sideTime, Math.max(0, frame.sideTime.length - count))
  momentsScratch.ll = ll
  momentsScratch.rr = rr
  momentsScratch.lr = (ll + rr) / 2 - 2 * ss
  return momentsScratch
}

function accumulate(target: Moments, m: Moments, k: number): void {
  target.ll += (m.ll - target.ll) * k
  target.rr += (m.rr - target.rr) * k
  target.lr += (m.lr - target.lr) * k
}

function median(values: Float32Array, count: number, scratch: Float32Array): number {
  const sub = scratch.subarray(0, count)
  sub.set(values.subarray(0, count))
  sub.sort()
  const mid = count >> 1
  return count % 2 === 1 ? sub[mid] : (sub[mid - 1] + sub[mid]) / 2
}
