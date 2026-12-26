import { createAudioFeatures, SPECTRUM_BANDS, type AudioFeatures } from '../types'
import {
  bandPowerDb,
  binForFrequency,
  buildLogBandEdges,
  clamp01,
  computePeak,
  computeRms,
  dbToUnit,
  fillLogSpectrum,
  follow,
  hzToNorm,
  linearToDb,
  sensitivityToDb,
  spectralFluxFromDb,
} from './dsp'
import { OnsetDetector } from './OnsetDetector'
import type { PitchEstimate } from './yin'

/** Loudness window mapped onto level 0..1 (dBFS of the RMS amplitude). */
export const LEVEL_FLOOR_DB = -58
export const LEVEL_CEIL_DB = -10
/** Analyser-scale dB range used for band energies and the spectrum. */
export const BAND_FLOOR_DB = -100
export const BAND_CEIL_DB = -38
/** Below this RMS level no onsets or pitches are reported. */
export const GATE_DB = -54
/** Minimum confidence for a pitch estimate to be used by visuals. */
export const PITCH_CONFIDENCE_MIN = 0.8

/**
 * Turns one analysis frame (dB spectrum + time-domain samples) into the
 * smoothed, normalized {@link AudioFeatures} consumed by the visualizations.
 * One extractor exists per stem, so every instrument is analysed independently.
 */
export class FeatureExtractor {
  readonly features: AudioFeatures = createAudioFeatures()
  private readonly prevUnit: Float32Array
  private readonly spectrumTmp = new Float32Array(SPECTRUM_BANDS)
  private readonly edges: Int32Array
  private readonly maxFluxBin: number
  private readonly onsets = new OnsetDetector()
  private fluxMax = 0.02
  private primed = false
  private pitchAge = 999

  constructor(
    readonly sampleRate: number,
    readonly fftSize: number,
  ) {
    this.prevUnit = new Float32Array(fftSize / 2)
    this.edges = buildLogBandEdges(SPECTRUM_BANDS, sampleRate, fftSize)
    this.maxFluxBin = Math.min(fftSize / 2, binForFrequency(16000, sampleRate, fftSize))
  }

  reset(): void {
    Object.assign(this.features, createAudioFeatures())
    this.prevUnit.fill(0)
    this.onsets.reset()
    this.fluxMax = 0.02
    this.primed = false
    this.pitchAge = 999
  }

  process(freqDb: Float32Array, timeData: Float32Array, dt: number, sensitivity = 1): AudioFeatures {
    return this.processObserved(freqDb, computeRms(timeData), computePeak(timeData), dt, sensitivity)
  }

  /** Uses existing measured levels without constructing or capturing audio samples. */
  processObserved(freqDb: Float32Array, rms: number, peak: number, dt: number, sensitivity = 1): AudioFeatures {
    const f = this.features
    const sens = sensitivityToDb(sensitivity)

    f.rms = rms
    f.peak = peak
    const rmsDb = linearToDb(f.rms)
    f.level = follow(f.level, dbToUnit(rmsDb + sens, LEVEL_FLOOR_DB, LEVEL_CEIL_DB), dt, 0.025, 0.22)

    const sr = this.sampleRate
    const n = this.fftSize
    const lowDb = bandPowerDb(freqDb, sr, n, 20, 250) + sens
    const midDb = bandPowerDb(freqDb, sr, n, 250, 2000) + sens
    const highDb = bandPowerDb(freqDb, sr, n, 2000, 16000) + sens
    f.low = follow(f.low, dbToUnit(lowDb, BAND_FLOOR_DB, BAND_CEIL_DB), dt, 0.03, 0.25)
    f.mid = follow(f.mid, dbToUnit(midDb, BAND_FLOOR_DB, BAND_CEIL_DB), dt, 0.03, 0.25)
    f.high = follow(f.high, dbToUnit(highDb + 8, BAND_FLOOR_DB, BAND_CEIL_DB), dt, 0.02, 0.2)

    let flux = spectralFluxFromDb(freqDb, this.prevUnit, BAND_FLOOR_DB, 70, this.maxFluxBin)
    if (!this.primed) {
      flux = 0
      this.primed = true
    }
    this.fluxMax = Math.max(flux, this.fluxMax * Math.exp(-dt / 4), 0.01)
    f.flux = follow(f.flux, clamp01(flux / this.fluxMax), dt, 0.01, 0.12)

    const strength = this.onsets.process(flux, dt, rmsDb > GATE_DB)
    f.onset = strength > 0
    if (f.onset) {
      f.onsetStrength = strength
      f.timeSinceOnset = 0
      f.pulse = Math.max(f.pulse, strength)
      f.onsetCount++
    } else {
      f.timeSinceOnset += dt
      f.pulse *= Math.exp(-dt / 0.2)
    }

    fillLogSpectrum(freqDb, this.edges, this.spectrumTmp, BAND_FLOOR_DB - sens, BAND_CEIL_DB - sens)
    for (let i = 0; i < SPECTRUM_BANDS; i++) {
      f.spectrum[i] = follow(f.spectrum[i], this.spectrumTmp[i], dt, 0.02, 0.15)
    }

    f.activity = follow(f.activity, f.level > 0.06 ? Math.min(1, f.level * 1.6) : 0, dt, 0.25, 1.5)

    this.pitchAge += dt
    if (this.pitchAge > 0.3) {
      f.pitchHz = null
      f.pitchConfidence *= Math.exp(-dt / 0.2)
    }
    if (f.pitchHz !== null) f.pitchNorm = follow(f.pitchNorm, hzToNorm(f.pitchHz), dt, 0.08, 0.08)
    return f
  }

  /** Incorporates an asynchronous pitch estimate (from the pitch worker). */
  applyPitch(estimate: PitchEstimate): void {
    const f = this.features
    if (estimate.hz !== null && estimate.confidence >= PITCH_CONFIDENCE_MIN && f.level > 0.08) {
      if (f.pitchHz === null || Math.abs(Math.log2(estimate.hz / f.pitchHz)) > 2 / 12) {
        f.pitchHz = estimate.hz
      } else {
        f.pitchHz = f.pitchHz * Math.sqrt(estimate.hz / f.pitchHz)
      }
      f.pitchConfidence = estimate.confidence
      this.pitchAge = 0
    } else {
      f.pitchConfidence = Math.min(f.pitchConfidence, estimate.confidence)
    }
  }
}
