/**
 * FFT spectrum for the Spectrum view.
 *
 * WING's adapter supplies calibrated 4096-point Hann-window bins, converted
 * to the raw scale expected by this renderer. Band sums compensate for the
 * Hann window's 1.5-bin equivalent noise bandwidth.
 *
 * Stereo is combined as the average POWER of left and right in each bin, so
 * opposite-phase content (left = -right) keeps its full energy instead of
 * cancelling as it would in a mono sum. Smoothing and peak hold also work on
 * power, never on dB values.
 */

/** Blackman window used by AnalyserNode: mean value (coherent gain) and mean square. */
export const BLACKMAN_COHERENT_GAIN = 0.42
export const BLACKMAN_MEAN_SQUARE = 0.42 * 0.42 + (0.5 * 0.5) / 2 + (0.08 * 0.08) / 2

/**
 * dB added to an AnalyserNode bin so that a sine at the bin centre reads its
 * level in dBFS: |X| = amplitude / 2 * coherent gain.
 */
export const ANALYSER_SINE_OFFSET_DB = 20 * Math.log10(2 / BLACKMAN_COHERENT_GAIN)

const SINE_GAIN = Math.pow(10, ANALYSER_SINE_OFFSET_DB / 10)

export const SPECTRUM_MIN_HZ = 20
export const SPECTRUM_MAX_HZ = 22000
/** Lowest level the view works with; digital silence is shown at this floor. */
export const SPECTRUM_FLOOR_DB = -140
/** Bins on each side of a peak that hold a sine's main lobe (Blackman: 3 bins). */
const MAIN_LOBE_BINS = 3

export const OCTAVE_BANDS_HZ = [31.5, 63, 125, 250, 500, 1000, 2000, 4000, 8000, 16000] as const

export type SpectrumChannels = 'combined' | 'split'

export interface SpectrumPeak {
  hz: number
  /** Level of the tone in dBFS, from the power of its whole main lobe (no scalloping loss). */
  db: number
}

/** Highest frequency shown: 22 kHz, or Nyquist when the sample rate is lower. */
export function spectrumTopHz(sampleRate: number): number {
  return Math.min(SPECTRUM_MAX_HZ, sampleRate / 2)
}

/** Position 0..1 of a frequency on the logarithmic axis. */
export function freqToPosition(hz: number, minHz: number, maxHz: number): number {
  return Math.log(hz / minHz) / Math.log(maxHz / minHz)
}

export function positionToFreq(position: number, minHz: number, maxHz: number): number {
  return minHz * Math.pow(maxHz / minHz, position)
}

const dbToPower = (db: number): number => (Number.isFinite(db) ? Math.pow(10, db / 10) : 0)
const powerToDb = (power: number): number => (power > 0 ? Math.max(SPECTRUM_FLOOR_DB, 10 * Math.log10(power)) : SPECTRUM_FLOOR_DB)

/** Converts adapted Hann-bin power into dBFS (sine = 0 dBFS). */
export function rawPowerToDbfs(power: number): number {
  return powerToDb((power * SINE_GAIN) / 1.5)
}

export interface SpectrumOptions {
  /** Averaging time constant in seconds (0 = none). */
  smoothing: number
  /** Seconds a held peak stays before it falls. */
  holdSeconds: number
  /** How fast a held peak falls after the hold, in dB per second. */
  fallDbPerSecond: number
}

export const DEFAULT_SPECTRUM_OPTIONS: SpectrumOptions = { smoothing: 0.12, holdSeconds: 1.5, fallDbPerSecond: 12 }

/**
 * Calibrated, smoothed spectrum of one source (mono or stereo). All arrays are
 * reused, so updating once per animation frame does not allocate.
 */
export class FftSpectrum {
  readonly bins: number
  readonly binHz: number
  readonly topHz: number
  /** Smoothed raw power per bin (left/right average for stereo). */
  readonly power: Float32Array
  readonly leftPower: Float32Array
  readonly rightPower: Float32Array | null
  /** Calibrated dBFS per bin, derived from `power` (sine at bin centre = its level). */
  readonly db: Float32Array
  readonly leftDb: Float32Array
  readonly rightDb: Float32Array | null
  /** Held maximum (dBFS per bin). */
  readonly holdDb: Float32Array
  private readonly holdAge: Float32Array
  private primed = false

  constructor(
    readonly sampleRate: number,
    fftSize: number,
    readonly channels: 1 | 2,
  ) {
    this.bins = fftSize / 2
    this.binHz = sampleRate / fftSize
    this.topHz = spectrumTopHz(sampleRate)
    this.power = new Float32Array(this.bins)
    this.leftPower = new Float32Array(this.bins)
    this.rightPower = channels === 2 ? new Float32Array(this.bins) : null
    this.db = new Float32Array(this.bins).fill(SPECTRUM_FLOOR_DB)
    this.leftDb = new Float32Array(this.bins).fill(SPECTRUM_FLOOR_DB)
    this.rightDb = channels === 2 ? new Float32Array(this.bins).fill(SPECTRUM_FLOOR_DB) : null
    this.holdDb = new Float32Array(this.bins).fill(SPECTRUM_FLOOR_DB)
    this.holdAge = new Float32Array(this.bins)
  }

  /** Clears smoothing and held peaks, e.g. after switching source. */
  reset(): void {
    this.primed = false
    this.power.fill(0)
    this.leftPower.fill(0)
    this.rightPower?.fill(0)
    this.db.fill(SPECTRUM_FLOOR_DB)
    this.leftDb.fill(SPECTRUM_FLOOR_DB)
    this.rightDb?.fill(SPECTRUM_FLOOR_DB)
    this.holdDb.fill(SPECTRUM_FLOOR_DB)
    this.holdAge.fill(0)
  }

  /**
   * Adds one analyser reading. `leftRaw`/`rightRaw` are AnalyserNode dB values
   * (uncalibrated); `rightRaw` is null for mono. `dt` is the time since the
   * previous reading in seconds.
   */
  process(leftRaw: Float32Array, rightRaw: Float32Array | null, dt: number, options: SpectrumOptions = DEFAULT_SPECTRUM_OPTIONS): void {
    const k = !this.primed || options.smoothing <= 0 ? 1 : 1 - Math.exp(-Math.max(dt, 0) / options.smoothing)
    const gain = SINE_GAIN
    const fall = options.fallDbPerSecond * Math.max(dt, 0)
    const right = this.rightPower && rightRaw ? rightRaw : null
    for (let i = 0; i < this.bins; i++) {
      const l = dbToPower(leftRaw[i])
      this.leftPower[i] += (l - this.leftPower[i]) * k
      let p = this.leftPower[i]
      if (right && this.rightPower) {
        const r = dbToPower(right[i])
        this.rightPower[i] += (r - this.rightPower[i]) * k
        p = (this.leftPower[i] + this.rightPower[i]) / 2
        if (this.rightDb) this.rightDb[i] = powerToDb(this.rightPower[i] * gain)
      }
      this.power[i] = p
      this.leftDb[i] = powerToDb(this.leftPower[i] * gain)
      const db = powerToDb(p * gain)
      this.db[i] = db
      if (db >= this.holdDb[i]) {
        this.holdDb[i] = db
        this.holdAge[i] = 0
      } else {
        this.holdAge[i] += Math.max(dt, 0)
        if (this.holdAge[i] > options.holdSeconds) this.holdDb[i] = Math.max(db, this.holdDb[i] - fall)
      }
    }
    this.primed = true
  }

  private binOf(hz: number): number {
    return Math.min(this.bins - 1, Math.max(1, Math.round(hz / this.binHz)))
  }

  /** Loudest bin between `minHz` and the top of the axis, with its tone level and refined frequency. */
  peak(minHz = SPECTRUM_MIN_HZ, maxHz = this.topHz): SpectrumPeak | null {
    const from = Math.max(1, Math.ceil(minHz / this.binHz))
    const to = Math.min(this.bins - 2, Math.floor(maxHz / this.binHz))
    let best = -1
    let bestPower = 0
    for (let i = from; i <= to; i++) {
      if (this.power[i] > bestPower) {
        bestPower = this.power[i]
        best = i
      }
    }
    if (best < 0) return null
    // Parabolic interpolation on the dB values of the peak and its neighbours.
    const a = powerToDb(this.power[best - 1])
    const b = powerToDb(this.power[best])
    const c = powerToDb(this.power[best + 1])
    const denom = a - 2 * b + c
    const shift = denom < 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (a - c)) / denom)) : 0
    let lobe = 0
    for (let i = Math.max(1, best - MAIN_LOBE_BINS); i <= Math.min(this.bins - 1, best + MAIN_LOBE_BINS); i++) lobe += this.power[i]
    return { hz: (best + shift) * this.binHz, db: rawPowerToDbfs(lobe) }
  }

  /** Displayed level (dBFS per bin) at a frequency: the loudest bin within half a bin either side. */
  levelAt(hz: number, channel: 'combined' | 'left' | 'right' = 'combined'): number {
    const source = channel === 'left' ? this.leftDb : channel === 'right' ? (this.rightDb ?? this.leftDb) : this.db
    const i = this.binOf(hz)
    return Math.max(source[i - 1] ?? SPECTRUM_FLOOR_DB, source[i], source[i + 1] ?? SPECTRUM_FLOOR_DB)
  }

  /**
   * Level of each octave band in dBFS: the summed power of the bins inside the
   * band (centre / sqrt 2 to centre * sqrt 2), so a sine inside a band reads
   * its own level and broadband sound reads the band's total.
   */
  bandLevels(centers: readonly number[] = OCTAVE_BANDS_HZ, out: Float32Array = new Float32Array(centers.length)): Float32Array {
    for (let b = 0; b < centers.length; b++) {
      const lo = centers[b] / Math.SQRT2
      const hi = Math.min(centers[b] * Math.SQRT2, this.topHz)
      let sum = 0
      if (hi > lo) {
        const from = Math.max(1, Math.ceil(lo / this.binHz))
        const to = Math.min(this.bins - 1, Math.floor(hi / this.binHz))
        for (let i = from; i <= to; i++) sum += this.power[i]
      }
      out[b] = rawPowerToDbfs(sum)
    }
    return out
  }

  /** Total level of everything between 20 Hz and the top of the axis, in dBFS. */
  totalLevel(): number {
    let sum = 0
    const from = Math.max(1, Math.ceil(SPECTRUM_MIN_HZ / this.binHz))
    const to = Math.min(this.bins - 1, Math.floor(this.topHz / this.binHz))
    for (let i = from; i <= to; i++) sum += this.power[i]
    return rawPowerToDbfs(sum)
  }

  /**
   * One value per screen column for drawing: the loudest bin inside the
   * column's frequency range, or a linear interpolation between bins where
   * the columns are narrower than one bin (low frequencies).
   */
  columns(source: Float32Array, width: number, out: Float32Array, minHz = SPECTRUM_MIN_HZ, maxHz = this.topHz): Float32Array {
    for (let x = 0; x < width; x++) {
      const f0 = positionToFreq(x / width, minHz, maxHz)
      const f1 = positionToFreq((x + 1) / width, minHz, maxHz)
      const b0 = f0 / this.binHz
      const b1 = f1 / this.binHz
      const i0 = Math.ceil(b0)
      const i1 = Math.floor(b1)
      if (i1 >= i0) {
        let max = SPECTRUM_FLOOR_DB
        for (let i = i0; i <= Math.min(i1, this.bins - 1); i++) if (source[i] > max) max = source[i]
        out[x] = max
      } else {
        const mid = (b0 + b1) / 2
        const lo = Math.min(this.bins - 1, Math.max(0, Math.floor(mid)))
        const hi = Math.min(this.bins - 1, lo + 1)
        const t = mid - lo
        out[x] = source[lo] * (1 - t) + source[hi] * t
      }
    }
    return out
  }
}

/** Readable frequency: "440 Hz", "1.25 kHz", "12.5 kHz". */
export function formatFrequency(hz: number): string {
  if (Math.round(hz) < 1000) return `${Math.round(hz)} Hz`
  const k = hz / 1000
  return `${k < 10 ? k.toFixed(2).replace(/\.?0+$/, '') : k.toFixed(1).replace(/\.0$/, '')} kHz`
}

/** Readable level: "-6.0 dBFS", or "silence" at the floor. */
export function formatLevel(db: number): string {
  if (db <= SPECTRUM_FLOOR_DB + 0.5) return 'silence'
  return `${db.toFixed(1)} dBFS`
}
