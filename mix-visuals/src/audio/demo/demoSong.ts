import { createRng } from '../../utils/random'
import { midiToHz } from '../analysis/dsp'
import { STEM_LABELS, type StemKind } from '../types'

/**
 * Deterministic demo song built from generated test signals.
 *
 * It exists to validate instrument-specific visual responses without AI
 * separation. It is clearly labelled as synthetic in the UI and is never used
 * as a substitute for separating a real song.
 *
 * 120 BPM, 4/4, chord loop Am - F - C - G. Each section switches instruments
 * on and off so tests can verify that each visual responds only to its own stem.
 */
export const DEMO_BPM = 120
export const BEAT = 60 / DEMO_BPM
export const BAR = 4 * BEAT

export interface DemoNote {
  start: number
  end: number
  hz: number
}

export interface DemoDrumHit {
  time: number
  type: 'kick' | 'snare' | 'hat'
}

export interface DemoSection {
  name: string
  start: number
  end: number
  active: StemKind[]
}

export interface DemoStem {
  id: string
  kind: StemKind
  label: string
  samples: Float32Array
}

export interface DemoSong {
  title: string
  sampleRate: number
  duration: number
  stems: DemoStem[]
  drumHits: DemoDrumHit[]
  notes: Partial<Record<StemKind, DemoNote[]>>
  sections: DemoSection[]
}

export const DEMO_KINDS: StemKind[] = ['vocals', 'drums', 'bass', 'piano', 'guitar', 'strings']

const SECTION_PLAN: { name: string; bars: number; active: StemKind[] }[] = [
  { name: 'Intro', bars: 2, active: ['strings', 'piano'] },
  { name: 'Groove', bars: 4, active: ['strings', 'piano', 'bass', 'drums'] },
  { name: 'Full band', bars: 4, active: ['strings', 'piano', 'bass', 'drums', 'vocals', 'guitar'] },
  { name: 'Breakdown', bars: 2, active: ['vocals', 'piano'] },
  { name: 'Finale', bars: 4, active: ['strings', 'piano', 'bass', 'drums', 'vocals', 'guitar'] },
]

/** Chord loop as MIDI triads around middle C, with bass roots. */
const CHORDS = [
  { triad: [57, 60, 64], root: 33 }, // A minor
  { triad: [53, 57, 60], root: 29 }, // F major
  { triad: [55, 60, 64], root: 36 }, // C major (G-C-E voicing)
  { triad: [55, 59, 62], root: 31 }, // G major
]

const PEAK_TARGET: Record<string, number> = {
  drums: 0.55,
  bass: 0.42,
  vocals: 0.4,
  piano: 0.32,
  guitar: 0.3,
  strings: 0.26,
}

export interface DemoOptions {
  sampleRate?: number
  /** Total length in seconds (the arrangement is truncated). */
  duration?: number
  seed?: number
}

export function generateDemoSong(options: DemoOptions = {}): DemoSong {
  const sampleRate = options.sampleRate ?? 44100
  const fullLength = SECTION_PLAN.reduce((sum, s) => sum + s.bars, 0) * BAR
  const duration = Math.min(options.duration ?? fullLength, fullLength)
  const length = Math.round(duration * sampleRate)
  const rng = createRng(options.seed ?? 20261220)

  const sections: DemoSection[] = []
  let cursor = 0
  for (const plan of SECTION_PLAN) {
    const start = cursor
    const end = Math.min(cursor + plan.bars * BAR, duration)
    if (start < duration) sections.push({ name: plan.name, start, end, active: plan.active })
    cursor += plan.bars * BAR
  }

  const buffers = new Map<StemKind, Float32Array>()
  for (const kind of DEMO_KINDS) buffers.set(kind, new Float32Array(length))
  const notes: Partial<Record<StemKind, DemoNote[]>> = {}
  for (const kind of DEMO_KINDS) notes[kind] = []
  const drumHits: DemoDrumHit[] = []

  const ctx: SynthContext = { sampleRate, length, rng }
  const totalBars = Math.ceil(duration / BAR)
  for (let bar = 0; bar < totalBars; bar++) {
    const barStart = bar * BAR
    const section = sections.find((s) => barStart >= s.start - 1e-9 && barStart < s.end)
    if (!section) continue
    const chord = CHORDS[bar % CHORDS.length]
    const active = new Set(section.active)
    const finaleIndex = section.name === 'Finale' ? (barStart - section.start) / BAR : -1
    const dynamics = finaleIndex >= 0 ? 0.55 + 0.15 * finaleIndex : section.name === 'Intro' ? 0.7 : 0.85

    if (active.has('strings')) {
      const out = buffers.get('strings') as Float32Array
      for (const m of chord.triad) {
        const hz = midiToHz(m)
        synthString(ctx, out, barStart, BAR, hz, 0.33 * dynamics)
      }
      notes.strings?.push({ start: barStart, end: barStart + BAR, hz: midiToHz(chord.triad[0]) })
    }
    if (active.has('piano')) {
      const out = buffers.get('piano') as Float32Array
      for (let beat = 0; beat < 4; beat++) {
        const m = chord.triad[(beat + (beat === 3 ? 1 : 0)) % 3] + 12
        const start = barStart + beat * BEAT
        synthPiano(ctx, out, start, midiToHz(m), 0.5 * dynamics)
        notes.piano?.push({ start, end: start + 0.9, hz: midiToHz(m) })
      }
    }
    if (active.has('bass')) {
      const out = buffers.get('bass') as Float32Array
      for (let eighth = 0; eighth < 8; eighth++) {
        const start = barStart + eighth * (BEAT / 2)
        const hz = midiToHz(chord.root + (eighth === 6 ? 12 : 0))
        synthBass(ctx, out, start, BEAT / 2 - 0.02, hz, 0.9 * dynamics)
        notes.bass?.push({ start, end: start + BEAT / 2 - 0.02, hz })
      }
    }
    if (active.has('drums')) {
      const out = buffers.get('drums') as Float32Array
      for (let eighth = 0; eighth < 8; eighth++) {
        const t = barStart + eighth * (BEAT / 2)
        if (eighth === 0 || eighth === 4) {
          synthKick(ctx, out, t, dynamics)
          drumHits.push({ time: t, type: 'kick' })
        } else if (eighth === 2 || eighth === 6) {
          synthSnare(ctx, out, t, dynamics)
          drumHits.push({ time: t, type: 'snare' })
        } else {
          synthHat(ctx, out, t, 0.35 * dynamics)
          drumHits.push({ time: t, type: 'hat' })
        }
      }
    }
    if (active.has('vocals')) {
      const out = buffers.get('vocals') as Float32Array
      const phrase = [
        { beat: 0, len: 1.5, tone: 2, octave: 12 },
        { beat: 2, len: 1, tone: 1, octave: 12 },
        { beat: 3, len: 0.75, tone: 0, octave: 12 },
      ]
      for (const p of phrase) {
        const hz = midiToHz(chord.triad[p.tone] + p.octave - 12)
        const start = barStart + p.beat * BEAT
        const len = p.len * BEAT
        synthVoice(ctx, out, start, len, hz, 0.6 * dynamics)
        notes.vocals?.push({ start, end: start + len, hz })
      }
    }
    if (active.has('guitar')) {
      const out = buffers.get('guitar') as Float32Array
      for (let strum = 0; strum < 4; strum++) {
        const start = barStart + (strum + 0.5) * BEAT
        chord.triad.forEach((m, i) => {
          synthPluck(ctx, out, start + i * 0.012, BEAT * 0.9, midiToHz(m), 0.5 * dynamics)
        })
        notes.guitar?.push({ start, end: start + BEAT * 0.9, hz: midiToHz(chord.triad[0]) })
      }
    }
  }

  const stems: DemoStem[] = DEMO_KINDS.map((kind) => {
    const samples = buffers.get(kind) as Float32Array
    normalizePeak(samples, PEAK_TARGET[kind] ?? 0.3)
    return { id: kind, kind, label: STEM_LABELS[kind], samples }
  })

  return {
    title: 'Demo signals (synthetic test song)',
    sampleRate,
    duration,
    stems,
    drumHits: drumHits.filter((h) => h.time < duration),
    notes,
    sections,
  }
}

interface SynthContext {
  sampleRate: number
  length: number
  rng: () => number
}

function range(ctx: SynthContext, start: number, seconds: number): [number, number] {
  const i0 = Math.max(0, Math.round(start * ctx.sampleRate))
  const i1 = Math.min(ctx.length, Math.round((start + seconds) * ctx.sampleRate))
  return [i0, i1]
}

function normalizePeak(samples: Float32Array, target: number): void {
  let peak = 0
  for (let i = 0; i < samples.length; i++) peak = Math.max(peak, Math.abs(samples[i]))
  if (peak <= 0) return
  const g = target / peak
  for (let i = 0; i < samples.length; i++) samples[i] *= g
}

function synthKick(ctx: SynthContext, out: Float32Array, start: number, gain: number): void {
  const [i0, i1] = range(ctx, start, 0.32)
  let phase = 0
  for (let i = i0; i < i1; i++) {
    const t = (i - i0) / ctx.sampleRate
    const f = 48 + 110 * Math.exp(-t / 0.035)
    phase += (2 * Math.PI * f) / ctx.sampleRate
    const env = Math.exp(-t / 0.11)
    const click = t < 0.004 ? (ctx.rng() * 2 - 1) * 0.4 : 0
    out[i] += gain * (Math.sin(phase) * env + click)
  }
}

function synthSnare(ctx: SynthContext, out: Float32Array, start: number, gain: number): void {
  const [i0, i1] = range(ctx, start, 0.25)
  let prev = 0
  for (let i = i0; i < i1; i++) {
    const t = (i - i0) / ctx.sampleRate
    const noise = ctx.rng() * 2 - 1
    const bright = noise - prev * 0.6
    prev = noise
    const tone = Math.sin(2 * Math.PI * 185 * t) * Math.exp(-t / 0.05)
    out[i] += gain * (0.75 * bright * Math.exp(-t / 0.075) + 0.5 * tone)
  }
}

function synthHat(ctx: SynthContext, out: Float32Array, start: number, gain: number): void {
  const [i0, i1] = range(ctx, start, 0.08)
  let prev = 0
  for (let i = i0; i < i1; i++) {
    const t = (i - i0) / ctx.sampleRate
    const noise = ctx.rng() * 2 - 1
    const hp = noise - prev
    prev = noise
    out[i] += gain * hp * Math.exp(-t / 0.022)
  }
}

function synthBass(ctx: SynthContext, out: Float32Array, start: number, len: number, hz: number, gain: number): void {
  const [i0, i1] = range(ctx, start, len)
  const w = (2 * Math.PI * hz) / ctx.sampleRate
  for (let i = i0; i < i1; i++) {
    const n = i - i0
    const t = n / ctx.sampleRate
    const attack = Math.min(1, t / 0.008)
    const release = Math.min(1, (len - t) / 0.03)
    const env = attack * release * (0.65 + 0.35 * Math.exp(-t / 0.12))
    const x = Math.sin(w * n) + 0.28 * Math.sin(2 * w * n) + 0.1 * Math.sin(3 * w * n)
    out[i] += gain * Math.tanh(1.3 * x) * env
  }
}

function synthPiano(ctx: SynthContext, out: Float32Array, start: number, hz: number, gain: number): void {
  const len = 1.1
  const [i0, i1] = range(ctx, start, len)
  const w = (2 * Math.PI * hz) / ctx.sampleRate
  for (let i = i0; i < i1; i++) {
    const n = i - i0
    const t = n / ctx.sampleRate
    const attack = Math.min(1, t / 0.003)
    const release = Math.min(1, (len - t) / 0.05)
    const env = attack * release
    const x =
      Math.sin(w * n) * Math.exp(-t / 0.55) +
      0.45 * Math.sin(2 * w * n) * Math.exp(-t / 0.3) +
      0.22 * Math.sin(3 * w * n) * Math.exp(-t / 0.18)
    out[i] += gain * x * env
  }
}

function synthVoice(ctx: SynthContext, out: Float32Array, start: number, len: number, hz: number, gain: number): void {
  const [i0, i1] = range(ctx, start, len)
  const amps = [1, 0.55, 0.38, 0.22, 0.12, 0.07]
  let phase = 0
  for (let i = i0; i < i1; i++) {
    const t = (i - i0) / ctx.sampleRate
    const vibratoDepth = Math.min(1, Math.max(0, (t - 0.15) / 0.2)) * 0.005
    const f = hz * (1 + vibratoDepth * Math.sin(2 * Math.PI * 5.5 * t))
    phase += (2 * Math.PI * f) / ctx.sampleRate
    const attack = Math.min(1, t / 0.045)
    const release = Math.min(1, (len - t) / 0.08)
    let x = 0
    for (let h = 0; h < amps.length; h++) x += amps[h] * Math.sin((h + 1) * phase)
    out[i] += gain * x * attack * Math.max(0, release)
  }
}

function synthPluck(ctx: SynthContext, out: Float32Array, start: number, len: number, hz: number, gain: number): void {
  const [i0, i1] = range(ctx, start, len)
  const period = Math.max(2, Math.round(ctx.sampleRate / hz))
  const ring = new Float32Array(period)
  for (let i = 0; i < period; i++) ring[i] = ctx.rng() * 2 - 1
  let idx = 0
  for (let i = i0; i < i1; i++) {
    const t = (i - i0) / ctx.sampleRate
    const next = (idx + 1) % period
    const v = ring[idx]
    ring[idx] = 0.497 * (v + ring[next])
    idx = next
    const release = Math.min(1, (len - t) / 0.04)
    out[i] += gain * v * Math.max(0, release)
  }
}

function synthString(ctx: SynthContext, out: Float32Array, start: number, len: number, hz: number, gain: number): void {
  const [i0, i1] = range(ctx, start, len)
  const detune = [1 - 0.0023, 1 + 0.0023]
  const phases = [0, 0.37]
  let lp = 0
  const alpha = 1 - Math.exp((-2 * Math.PI * 2200) / ctx.sampleRate)
  for (let i = i0; i < i1; i++) {
    const t = (i - i0) / ctx.sampleRate
    let x = 0
    for (let v = 0; v < 2; v++) {
      phases[v] += (hz * detune[v]) / ctx.sampleRate
      phases[v] -= Math.floor(phases[v])
      x += 2 * phases[v] - 1
    }
    lp += alpha * (x * 0.5 - lp)
    const attack = Math.min(1, t / 0.45)
    const release = Math.min(1, (len - t) / 0.35)
    out[i] += gain * lp * attack * Math.max(0, release)
  }
}
