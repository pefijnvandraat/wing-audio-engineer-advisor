import { describe, expect, it, vi } from 'vitest'
import { SpectrumHistory } from '../audio/analysis/spectrumHistory'
import { SpectrumSignal } from '../audio/analysis/spectrumSignal'
import { readDemoSpectrum, readSpectrum, updateDemoSpectrum, updateSpectrum, type SpectrumReading } from './spectrum'

function reading(capturedAt: number): SpectrumReading {
  const bins = Array.from({ length: 2049 }, (_, i) => ({
    frequencyHz: i * 48000 / 4096,
    levelDbfs: '-Infinity' as number | string,
  }))
  bins[84].levelDbfs = 20 * Math.log10(0.5)
  bins[85].levelDbfs = 0
  bins[86].levelDbfs = 20 * Math.log10(0.5)
  return { id: 'one', label: 'Synthetic', sampleRate: 48000, capturedAt, bins }
}

describe('WING spectrum adapter', () => {
  it('uses the calibrated Hann bins without making up samples in time', () => {
    const now = Date.now()
    updateSpectrum(reading(now))
    const source = { id: 'one', label: 'Synthetic', note: '', tap: { channels: 1 } }
    const signal = new SpectrumSignal(source, 48000)
    signal.update(0.1)
    expect(signal.fft.db[85]).toBeCloseTo(0, 3)
    expect(signal.peak?.db).toBeCloseTo(0, 3)
    const history = new SpectrumHistory(1, 1)
    history.advance(0.1, true, 0, (_id, out) => { out[0] = 1 })
    history.advance(1.1, true, 0, (_id, out) => { out[0] = 2 })
    expect(history.has(2)).toBe(true)
    expect(history.has(3)).toBe(false)
    expect(history.has(22)).toBe(true)
    updateSpectrum(null)
  })

  it('rejects incomplete or expired data and clears a previous reading', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-01T12:00:00Z'))
    const now = Date.now()
    updateSpectrum(reading(now))
    expect(readSpectrum()).not.toBeNull()
    const signal = new SpectrumSignal({ id: 'one', label: 'Synthetic', note: '', tap: { channels: 1 } }, 48000)
    signal.update(0.1)
    expect(signal.peak).not.toBeNull()
    const partial = reading(now)
    partial.bins.pop()
    updateSpectrum(partial)
    expect(readSpectrum()).toBeNull()
    updateSpectrum(reading(now))
    vi.advanceTimersByTime(2501)
    expect(readSpectrum()).toBeNull()
    signal.update(0.1)
    expect(signal.peak).toBeNull()
    expect(signal.fft.totalLevel()).toBe(-140)
    updateSpectrum(null)
    vi.useRealTimers()
  })

  it('retains independently timed demo slices but discards them when mappings change', () => {
    const now = Date.now()
    const sources = [{ id: 'one', label: 'Synthetic', note: '', tap: { channels: 1 } }]
    const frame = (capturedAt: number, value: number) => ({
      capturedAt, bins: new Map([['one', new Float32Array(2048).fill(value)]]),
    })
    updateDemoSpectrum({ key: 'one:vocals', capturedAt: now, sources, frames: [frame(now - 100, -10), frame(now - 50, -20)] })
    updateDemoSpectrum({ key: 'one:vocals', capturedAt: now, sources, frames: [frame(now, -30)] })
    expect(readDemoSpectrum()?.frames.map((x) => x.capturedAt)).toEqual([now - 100, now - 50, now])
    const signal = new SpectrumSignal(sources[0], 44100)
    const values = readDemoSpectrum()!.frames.map((sample) => {
      signal.update(0.05, sample)
      return signal.fft.db[85]
    })
    expect(values[0]).toBeGreaterThan(values[1])
    expect(values[1]).toBeGreaterThan(values[2])
    updateDemoSpectrum({ key: 'one:guitar', capturedAt: now, sources, frames: [frame(now, -40)] })
    expect(readDemoSpectrum()?.frames).toHaveLength(1)
    updateDemoSpectrum(null)
  })
})
