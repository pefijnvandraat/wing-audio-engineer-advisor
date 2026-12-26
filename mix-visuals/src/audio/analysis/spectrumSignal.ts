import { readDemoSpectrum, readSpectrum, type DemoSpectrumFrame, type SpectrumSource } from '../../wing/spectrum'
import { ANALYSER_SINE_OFFSET_DB, FftSpectrum, type SpectrumPeak } from './spectrum'

/** A bounded snapshot of one existing tap. The chart never connects or starts audio nodes. */
export class SpectrumSignal {
  readonly fft: FftSpectrum
  private readonly bins: Float32Array<ArrayBuffer>
  private lastCapturedAt = -1
  peak: SpectrumPeak | null = null

  constructor(readonly source: SpectrumSource, sampleRate: number) {
    this.fft = new FftSpectrum(sampleRate, 4096, 1)
    this.bins = new Float32Array(this.fft.bins)
  }

  update(dt: number, demoFrame?: DemoSpectrumFrame) {
    const demo = readDemoSpectrum()
    const frame = demoFrame ?? demo?.frames.at(-1)
    const demoBins = frame?.bins.get(this.source.id)
    if (demo && frame && demoBins && this.fft.sampleRate === 44100) {
      if (frame.capturedAt !== this.lastCapturedAt) {
        this.bins.set(demoBins)
        this.lastCapturedAt = frame.capturedAt
      }
      this.fft.process(this.bins, null, dt)
      this.peak = this.fft.peak()
      return
    }
    const sample = readSpectrum()
    if (!sample || sample.id !== this.source.id || sample.sampleRate !== this.fft.sampleRate) {
      if (this.lastCapturedAt !== -1) {
        this.fft.reset()
        this.lastCapturedAt = -1
        this.peak = null
      }
      return
    }
    if (sample.capturedAt !== this.lastCapturedAt) {
      for (let i = 0; i < this.bins.length; i++) {
        const level = sample.bins[i].levelDbfs
        this.bins[i] = typeof level === 'number' ? level - ANALYSER_SINE_OFFSET_DB : -Infinity
      }
      this.lastCapturedAt = sample.capturedAt
    }
    this.fft.process(this.bins, null, dt)
    this.peak = this.fft.peak()
  }
}

/** Live AI's undelayed input is on a different clock from the returned parts. */
export function spectrumGroup(signals: SpectrumSignal[], selectedId: string) {
  const mix = signals.find((s) => s.source.id === 'all') ?? signals[0]
  const selected = signals.find((s) => s.source.id === selectedId) ?? mix
  if (selected?.source.id === 'input-now') return { mix: selected, selected, parts: [selected] }
  const parts = signals.filter((s) => s.source.id !== 'all' && s.source.id !== 'input-now')
  return { mix, selected, parts }
}
