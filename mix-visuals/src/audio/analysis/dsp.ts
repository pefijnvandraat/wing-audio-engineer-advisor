/**
 * Pure digital-signal-processing helpers. Everything here is allocation-free
 * (callers pass output buffers) so it can run inside the render loop.
 */

export const DB_FLOOR = -160

export function clamp01(x: number): number {
  return x < 0 ? 0 : x > 1 ? 1 : x
}

export function computeRms(data: Float32Array): number {
  let sum = 0
  for (let i = 0; i < data.length; i++) sum += data[i] * data[i]
  return data.length > 0 ? Math.sqrt(sum / data.length) : 0
}

export function computePeak(data: Float32Array): number {
  let peak = 0
  for (let i = 0; i < data.length; i++) {
    const v = Math.abs(data[i])
    if (v > peak) peak = v
  }
  return peak
}

export function linearToDb(x: number): number {
  return x > 0 ? Math.max(DB_FLOOR, 20 * Math.log10(x)) : DB_FLOOR
}

/** Maps a dB value onto 0..1 between `floorDb` and `ceilDb`. */
export function dbToUnit(db: number, floorDb: number, ceilDb: number): number {
  return clamp01((db - floorDb) / (ceilDb - floorDb))
}

/** dB gain corresponding to a linear sensitivity multiplier. */
export function sensitivityToDb(sensitivity: number): number {
  return 20 * Math.log10(Math.max(0.05, sensitivity))
}

export function binForFrequency(hz: number, sampleRate: number, fftSize: number): number {
  return Math.round((hz * fftSize) / sampleRate)
}

/**
 * Mean power of the bins between lowHz and highHz, returned in dB. `freqDb` is
 * the dB magnitude spectrum as produced by AnalyserNode.getFloatFrequencyData.
 */
export function bandPowerDb(
  freqDb: Float32Array,
  sampleRate: number,
  fftSize: number,
  lowHz: number,
  highHz: number,
): number {
  const lo = Math.max(1, binForFrequency(lowHz, sampleRate, fftSize))
  const hi = Math.min(freqDb.length - 1, binForFrequency(highHz, sampleRate, fftSize))
  if (hi < lo) return DB_FLOOR
  let power = 0
  for (let i = lo; i <= hi; i++) {
    const db = freqDb[i]
    if (db > DB_FLOOR) power += Math.pow(10, db / 10)
  }
  power /= hi - lo + 1
  return power > 0 ? Math.max(DB_FLOOR, 10 * Math.log10(power)) : DB_FLOOR
}

/**
 * Converts a dB spectrum into 0..1 units (in place into `out`) and returns the
 * log-spectral flux: the mean positive change versus `prev`, which is then
 * overwritten with the new frame. Only bins up to `maxBin` are considered.
 */
export function spectralFluxFromDb(
  freqDb: Float32Array,
  prev: Float32Array,
  floorDb: number,
  rangeDb: number,
  maxBin: number,
): number {
  const n = Math.min(maxBin, freqDb.length, prev.length)
  let flux = 0
  for (let i = 1; i < n; i++) {
    const u = clamp01((freqDb[i] - floorDb) / rangeDb)
    const d = u - prev[i]
    if (d > 0) flux += d
    prev[i] = u
  }
  return n > 1 ? flux / (n - 1) : 0
}

/** Edges (bin indices, length bands+1) of logarithmically spaced bands. */
export function buildLogBandEdges(
  bands: number,
  sampleRate: number,
  fftSize: number,
  minHz = 30,
  maxHz = 16000,
): Int32Array {
  const edges = new Int32Array(bands + 1)
  const nyquistBin = fftSize / 2 - 1
  const ratio = Math.log(maxHz / minHz)
  for (let b = 0; b <= bands; b++) {
    const hz = minHz * Math.exp((ratio * b) / bands)
    edges[b] = Math.min(nyquistBin, Math.max(1, binForFrequency(hz, sampleRate, fftSize)))
  }
  for (let b = 1; b <= bands; b++) {
    if (edges[b] <= edges[b - 1]) edges[b] = Math.min(nyquistBin, edges[b - 1] + 1)
  }
  return edges
}

/** Fills `out` with the maximum normalized level found in each log band. */
export function fillLogSpectrum(
  freqDb: Float32Array,
  edges: Int32Array,
  out: Float32Array,
  floorDb: number,
  ceilDb: number,
): void {
  for (let b = 0; b < out.length; b++) {
    const lo = edges[b]
    const hi = Math.max(lo, edges[b + 1] - 1)
    let maxDb = DB_FLOOR
    for (let i = lo; i <= hi && i < freqDb.length; i++) if (freqDb[i] > maxDb) maxDb = freqDb[i]
    out[b] = dbToUnit(maxDb, floorDb, ceilDb)
  }
}

/** Frame-rate independent exponential smoothing coefficient. */
export function smoothingCoefficient(dt: number, tau: number): number {
  if (tau <= 0) return 1
  return 1 - Math.exp(-Math.max(0, dt) / tau)
}

/** Envelope follower with separate attack and release time constants (seconds). */
export function follow(current: number, target: number, dt: number, attack: number, release: number): number {
  const tau = target > current ? attack : release
  return current + (target - current) * smoothingCoefficient(dt, tau)
}

export const PITCH_MIN_HZ = 40
export const PITCH_MAX_HZ = 2000

/** Log-scaled position of a frequency between PITCH_MIN_HZ and PITCH_MAX_HZ. */
export function hzToNorm(hz: number): number {
  return clamp01(Math.log2(hz / PITCH_MIN_HZ) / Math.log2(PITCH_MAX_HZ / PITCH_MIN_HZ))
}

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B']

/** Nearest equal-tempered note name (A4 = 440 Hz) and deviation in cents. */
export function hzToNote(hz: number): { name: string; cents: number; midi: number } {
  const midiFloat = 69 + 12 * Math.log2(hz / 440)
  const midi = Math.round(midiFloat)
  const cents = Math.round((midiFloat - midi) * 100)
  const name = NOTE_NAMES[((midi % 12) + 12) % 12] + String(Math.floor(midi / 12) - 1)
  return { name, cents, midi }
}

export function midiToHz(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12)
}
