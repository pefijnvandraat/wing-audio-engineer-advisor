import { buildStageBands, type SoundstageFeatures } from '../audio/analysis/soundstage'
import type { EngineState } from '../audio/AudioEngine'
import { createAudioFeatures, createGlobalFeatures, type AudioFeatures } from '../audio/types'
import { FeatureExtractor } from '../audio/analysis/FeatureExtractor'
import { ANALYSER_SINE_OFFSET_DB } from '../audio/analysis/spectrum'
import { readDemoSpectrum, readSpectrum, type SpectrumReading, type SpectrumSource } from '../wing/spectrum'

const features = new Map<string, AudioFeatures>()
const stages = new Map<string, SoundstageFeatures>()
let spectral: { id: string; sampleRate: number; capturedAt: number; extractor: FeatureExtractor } | null = null
const pendingOnsets = new Set<string>()

function clearSpectral(value: AudioFeatures): void {
  value.low = value.mid = value.high = value.flux = value.onsetStrength = value.pulse = 0
  value.onset = false
  value.spectrum.fill(0)
}

export const analysisEngine = {
  global: createGlobalFeatures(),
  stageActive: false,
  stagePlaying: false,
  stageResponse: 0.6,
  stageLayout: buildStageBands(48000, 4096),
  getFeatures(id: string): AudioFeatures | undefined {
    return features.get(id)
  },
  getStage(id: string): SoundstageFeatures | undefined {
    return stages.get(id)
  },
  update(dt: number, _sensitivity: number): void {
    if (spectral && readSpectrum()?.id !== spectral.id) {
      const value = features.get(spectral.id)
      if (value) clearSpectral(value)
      pendingOnsets.delete(spectral.id)
      spectral = null
    }
    for (const [id, value] of features) {
      value.onset = pendingOnsets.delete(id)
      value.pulse *= Math.exp(-Math.max(0, Math.min(dt, 0.1)) / 0.2)
    }
  },
}

export function updateFeature(id: string, rmsDbfs: number | null, peakDbfs: number | null, reading: SpectrumReading | null): void {
  let value = features.get(id)
  if (!value) {
    value = createAudioFeatures()
    features.set(id, value)
  }
  const rms = typeof rmsDbfs === 'number' && Number.isFinite(rmsDbfs) ? Math.pow(10, Math.max(-160, Math.min(0, rmsDbfs)) / 20) : 0
  const peak = typeof peakDbfs === 'number' && Number.isFinite(peakDbfs) ? Math.pow(10, Math.max(-160, Math.min(0, peakDbfs)) / 20) : 0
  value.rms = rms
  value.peak = peak
  value.level = rms > 0 && rmsDbfs !== null ? Math.max(0, Math.min(1, (rmsDbfs + 60) / 60)) : 0
  value.activity = value.level
  if (!reading || reading.id !== id || rmsDbfs === null || !Number.isFinite(rmsDbfs)) {
    clearSpectral(value)
    pendingOnsets.delete(id)
    if (spectral?.id === id) spectral = null
    return
  }
  if (!spectral || spectral.id !== id || spectral.sampleRate !== reading.sampleRate ||
      reading.capturedAt < spectral.capturedAt || reading.capturedAt - spectral.capturedAt > 2500) {
    spectral = { id, sampleRate: reading.sampleRate, capturedAt: -1, extractor: new FeatureExtractor(reading.sampleRate, 4096) }
  }
  if (reading.capturedAt === spectral.capturedAt) return
  const dt = spectral.capturedAt < 0 ? 0.1 : Math.max(0.001, (reading.capturedAt - spectral.capturedAt) / 1000)
  const bins = new Float32Array(2048)
  for (let i = 0; i < bins.length; i++) {
    const level = reading.bins[i].levelDbfs
    bins[i] = typeof level === 'number' ? level - ANALYSER_SINE_OFFSET_DB : -Infinity
  }
  const extracted = spectral.extractor.processObserved(bins, rms, peak, dt)
  spectral.capturedAt = reading.capturedAt
  value.low = extracted.low; value.mid = extracted.mid; value.high = extracted.high
  value.flux = extracted.flux; value.onsetStrength = extracted.onsetStrength
  value.timeSinceOnset = extracted.timeSinceOnset; value.onsetCount = extracted.onsetCount
  value.pulse = extracted.pulse; value.spectrum.set(extracted.spectrum)
  if (extracted.onset) pendingOnsets.add(id)
}

export function updateDemoFeature(id: string, sample: AudioFeatures): void {
  const target = features.get(id)
  if (!target) return
  const spectrum = target.spectrum
  Object.assign(target, sample)
  target.spectrum = spectrum
  spectrum.set(sample.spectrum)
  if (sample.onset) pendingOnsets.add(id)
}

export function retainFeatures(ids: Set<string>): void {
  for (const id of features.keys()) if (!ids.has(id)) { features.delete(id); pendingOnsets.delete(id) }
  for (const id of stages.keys()) if (!ids.has(id)) stages.delete(id)
  if (spectral && !ids.has(spectral.id)) spectral = null
}

export function clearFeatures(): void {
  features.clear()
  stages.clear()
  spectral = null
  pendingOnsets.clear()
  Object.assign(analysisEngine.global, createGlobalFeatures())
}

export function replaceStages(values: Map<string, SoundstageFeatures>): void {
  stages.clear()
  for (const [id, value] of values) stages.set(id, value)
}

export const audioEngine = {
  context: { get sampleRate(): number { return readDemoSpectrum() ? 44100 : readSpectrum()?.sampleRate ?? 48000 } },
  seekCount: 0,
  getState: (): EngineState => readDemoSpectrum() || readSpectrum() ? 'live' : 'empty',
  getCurrentTime: (): number => (readDemoSpectrum()?.capturedAt ?? readSpectrum()?.capturedAt ?? 0) / 1000,
  spectrumSources: (): SpectrumSource[] => {
    const demo = readDemoSpectrum()
    if (demo) return demo.sources
    const reading = readSpectrum()
    return reading ? [{ id: reading.id, label: reading.label, note: 'One measured input spectrum.', tap: { channels: 1 } }] : []
  },
  debugInfo: () => ({ liveInput: null as { mode: string; delaySeconds: number | null } | null }),
}
