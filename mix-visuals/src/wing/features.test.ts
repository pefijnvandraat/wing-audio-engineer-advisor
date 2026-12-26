import { afterEach, describe, expect, it, vi } from 'vitest'
import { analysisEngine, clearFeatures, retainFeatures, updateFeature } from '../app/controller'
import { readSpectrum, updateSpectrum, type SpectrumReading } from './spectrum'

function sample(id: string, capturedAt: number): SpectrumReading {
  const bins = Array.from({ length: 2049 }, (_, i) => ({
    frequencyHz: i * 48000 / 4096,
    levelDbfs: '-Infinity' as number | string,
  }))
  bins[85].levelDbfs = -6
  return { id, label: 'Synthetic', sampleRate: 48000, capturedAt, bins }
}

afterEach(() => {
  clearFeatures()
  updateSpectrum(null)
  vi.useRealTimers()
})

describe('WING feature input', () => {
  it('uses only the selected measured spectrum and clears it when missing or expired', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-01T12:00:00Z'))
    const now = Date.now()
    updateSpectrum(sample('one', now))
    updateFeature('one', -18, -6, readSpectrum())
    updateFeature('two', -20, -8, readSpectrum())
    const first = analysisEngine.getFeatures('one')!
    const second = analysisEngine.getFeatures('two')!
    expect(first.mid).toBeGreaterThan(0)
    expect(Math.max(...first.spectrum)).toBeGreaterThan(0)
    expect(first.onset).toBe(false)
    expect(first.pitchHz).toBeNull()
    expect(second.mid).toBe(0)
    expect(Math.max(...second.spectrum)).toBe(0)
    vi.advanceTimersByTime(2501)
    analysisEngine.update(0.016, 1)
    expect(first.mid).toBe(0)
    expect(Math.max(...first.spectrum)).toBe(0)
    retainFeatures(new Set(['two']))
    expect(analysisEngine.getFeatures('one')).toBeUndefined()
  })

  it('does not reprocess one spectrum reading as new onsets', () => {
    const now = Date.now()
    updateSpectrum(sample('one', now))
    for (let i = 0; i < 10; i++) {
      updateFeature('one', -18, -6, readSpectrum())
      analysisEngine.update(0.016, 1)
    }
    expect(analysisEngine.getFeatures('one')?.onsetCount).toBe(0)
  })
})
