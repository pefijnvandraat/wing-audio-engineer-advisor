import type { StemKind } from '../types'
import type { DemoSong } from './demoSong'

/**
 * Known stereo placement for the synthetic demo, so the Soundstage view can be
 * checked against the truth. `pan` uses the constant-power pan law (-1 left,
 * +1 right). `reverb` is the loudness of the reverb return relative to the dry
 * sound (RMS ratio); `room` sets how long the reverb rings.
 */
export interface DemoPlacement {
  pan: number
  reverb: number
  room: number
  description: string
}

export const DEMO_PLACEMENT: Record<string, DemoPlacement> = {
  vocals: { pan: 0, reverb: 0.15, room: 0.78, description: 'centre, close, a little reverb' },
  drums: { pan: 0, reverb: 0, room: 0, description: 'centre, dry, identical left and right' },
  bass: { pan: 0, reverb: 0, room: 0, description: 'centre, dry, identical left and right' },
  guitar: { pan: -0.6, reverb: 0, room: 0, description: 'left, dry' },
  piano: { pan: 0.6, reverb: 0.35, room: 0.8, description: 'right, medium reverb' },
  strings: { pan: 0, reverb: 1.2, room: 0.88, description: 'centre, far back in a large reverb' },
}

export interface StereoStem {
  left: Float32Array
  right: Float32Array
}

/**
 * Places each demo stem in stereo: constant-power pan of the dry signal plus a
 * deterministic stereo reverb. The result is scaled so the mid signal (L+R)/2
 * peaks where the mono stem did, which keeps the per-stem analysis levels of
 * the Universe view unchanged.
 */
export function renderDemoStereo(song: DemoSong): Map<StemKind, StereoStem> {
  const out = new Map<StemKind, StereoStem>()
  for (const stem of song.stems) {
    const placement = DEMO_PLACEMENT[stem.kind] ?? { pan: 0, reverb: 0, room: 0, description: '' }
    out.set(stem.kind, placeStem(stem.samples, song.sampleRate, placement))
  }
  return out
}

export function placeStem(dry: Float32Array, sampleRate: number, placement: DemoPlacement): StereoStem {
  const n = dry.length
  const angle = ((placement.pan + 1) * Math.PI) / 4
  // sqrt(2) keeps a centred sound at the same level in each channel as the mono source.
  const gl = Math.SQRT2 * Math.cos(angle)
  const gr = Math.SQRT2 * Math.sin(angle)
  const left = new Float32Array(n)
  const right = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    left[i] = dry[i] * gl
    right[i] = dry[i] * gr
  }
  if (placement.reverb > 0) {
    const wet = freeverb(dry, sampleRate, placement.room, 0.3)
    const scale = (placement.reverb * rms(dry)) / Math.max(1e-12, Math.sqrt((sumSquares(wet.left) + sumSquares(wet.right)) / (2 * n)))
    for (let i = 0; i < n; i++) {
      left[i] += wet.left[i] * scale
      right[i] += wet.right[i] * scale
    }
  }
  let dryPeak = 0
  let midPeak = 0
  for (let i = 0; i < n; i++) {
    dryPeak = Math.max(dryPeak, Math.abs(dry[i]))
    midPeak = Math.max(midPeak, Math.abs((left[i] + right[i]) / 2))
  }
  if (midPeak > 0 && dryPeak > 0) {
    const g = dryPeak / midPeak
    for (let i = 0; i < n; i++) {
      left[i] *= g
      right[i] *= g
    }
  }
  return { left, right }
}

const COMB_TUNING = [1116, 1188, 1277, 1356, 1422, 1491, 1557, 1617]
const ALLPASS_TUNING = [556, 441, 341, 225]
const STEREO_SPREAD = 23

/**
 * A Schroeder/Moorer reverb in the style of the public-domain Freeverb:
 * eight damped feedback combs in parallel and four allpasses in series per
 * channel. The right channel uses slightly longer delays, so its tail is
 * decorrelated from the left one, as in a real room.
 */
export function freeverb(input: Float32Array, sampleRate: number, feedback: number, damping: number): StereoStem {
  const scale = sampleRate / 44100
  return {
    left: reverbChannel(input, scale, 0, feedback, damping),
    right: reverbChannel(input, scale, STEREO_SPREAD, feedback, damping),
  }
}

function reverbChannel(input: Float32Array, scale: number, spread: number, feedback: number, damping: number): Float32Array {
  const n = input.length
  const out = new Float32Array(n)
  const combs = COMB_TUNING.map((d) => ({ buf: new Float32Array(Math.max(1, Math.round((d + spread) * scale))), idx: 0, store: 0 }))
  const allpasses = ALLPASS_TUNING.map((d) => ({ buf: new Float32Array(Math.max(1, Math.round((d + spread) * scale))), idx: 0 }))
  for (let i = 0; i < n; i++) {
    const x = input[i] * 0.015
    let sum = 0
    for (const c of combs) {
      const y = c.buf[c.idx]
      c.store = y * (1 - damping) + c.store * damping
      c.buf[c.idx] = x + c.store * feedback
      if (++c.idx >= c.buf.length) c.idx = 0
      sum += y
    }
    for (const a of allpasses) {
      const b = a.buf[a.idx]
      a.buf[a.idx] = sum + b * 0.5
      sum = b - sum
      if (++a.idx >= a.buf.length) a.idx = 0
    }
    out[i] = sum
  }
  return out
}

function sumSquares(x: Float32Array): number {
  let s = 0
  for (let i = 0; i < x.length; i++) s += x[i] * x[i]
  return s
}

function rms(x: Float32Array): number {
  return Math.sqrt(sumSquares(x) / Math.max(1, x.length))
}
