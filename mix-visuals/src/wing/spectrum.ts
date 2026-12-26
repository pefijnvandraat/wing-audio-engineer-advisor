export interface SpectrumBin {
  frequencyHz: number
  levelDbfs: number | string
}

export interface SpectrumReading {
  id: string
  label: string
  sampleRate: number
  capturedAt: number
  bins: SpectrumBin[]
}

export interface SpectrumSource {
  id: string
  label: string
  note: string
  tap: { channels: number }
}

let current: SpectrumReading | null = null
export interface DemoSpectrumFrame {
  capturedAt: number
  bins: Map<string, Float32Array>
}

let demo: { key: string; capturedAt: number; sources: SpectrumSource[]; frames: DemoSpectrumFrame[] } | null = null

export function updateDemoSpectrum(value: typeof demo): void {
  if (value && demo && value.key === demo.key) {
    const cutoff = value.capturedAt - 2500
    const first = value.frames[0]?.capturedAt ?? Infinity
    value.frames = [...demo.frames.filter((frame) => frame.capturedAt >= cutoff && frame.capturedAt < first), ...value.frames]
  }
  demo = value
}

export function readDemoSpectrum(): typeof demo {
  return demo && Date.now() >= demo.capturedAt && Date.now() - demo.capturedAt <= 2500 ? demo : null
}

export function updateSpectrum(reading: SpectrumReading | null): void {
  if (!reading) {
    current = null
    return
  }
  const age = Date.now() - reading.capturedAt
  if (!reading.id || !Number.isFinite(reading.sampleRate) || reading.sampleRate <= 0 ||
      !Number.isFinite(reading.capturedAt) || age < 0 || age > 2500 || reading.bins.length !== 2049) {
    current = null
    return
  }
  const binHz = reading.sampleRate / 4096
  for (let i = 0; i < reading.bins.length; i++) {
    const bin = reading.bins[i]
    if (!Number.isFinite(bin.frequencyHz) || Math.abs(bin.frequencyHz - i * binHz) > 0.01 ||
        !(typeof bin.levelDbfs === 'number' && Number.isFinite(bin.levelDbfs)) &&
        bin.levelDbfs !== '-Infinity') {
      current = null
      return
    }
  }
  current = reading
}

export function readSpectrum(): SpectrumReading | null {
  if (!current || Date.now() - current.capturedAt > 2500 || Date.now() < current.capturedAt) return null
  return current
}
