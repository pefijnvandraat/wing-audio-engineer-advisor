import { STEM_LABELS, type StemDescriptor, type StemKind } from '../types'

/**
 * Live Studio: the user says which input channel carries which instrument.
 * Each assignment is one mono channel or a stereo pair of channels. Nothing is
 * guessed from the sound: the kind is what the user (or the device's own
 * channel name) says.
 */
export interface StudioAssignment {
  id: string
  label: string
  kind: StemKind
  /** 0-based input channel. */
  left: number
  /** Second channel of a stereo pair, or null for a mono channel. */
  right: number | null
}

/** Kinds a studio channel can be shown as (the "mix" kind is for whole songs). */
export const STUDIO_KINDS: readonly StemKind[] = ['vocals', 'drums', 'bass', 'guitar', 'piano', 'strings', 'other']

/** Web Audio's channel limit, also used by the local bridge. */
export const MAX_STUDIO_PARTS = 50
export const PROVISIONAL_CHANNELS = 2

const NAME_HINTS: [RegExp, StemKind][] = [
  [/vocal|vox|voice|sing/i, 'vocals'],
  [/drum|kick|snare|hat|tom|overhead|perc/i, 'drums'],
  [/bass/i, 'bass'],
  [/guitar|gtr/i, 'guitar'],
  [/key|piano|synth|organ/i, 'piano'],
  [/string|violin|viola|cello/i, 'strings'],
]

/** The kind a channel name states, e.g. "Vocal mic" -> vocals. Unknown names stay "other". */
export function kindFromName(name: string): StemKind {
  for (const [pattern, kind] of NAME_HINTS) if (pattern.test(name)) return kind
  return 'other'
}

const SIDE = /\s*(left|right|\bL\b|\bR\b)\s*$/i

/**
 * One mono part per channel. When the device names its channels, those names
 * are used, and "X left" / "X right" become one stereo part.
 */
export function defaultAssignments(channels: number, names: readonly string[] | null = null): StudioAssignment[] {
  const out: StudioAssignment[] = []
  const count = Math.min(channels, MAX_STUDIO_PARTS)
  for (let ch = 0; ch < count; ch++) {
    const name = names?.[ch]?.trim()
    const next = ch + 1 < count ? names?.[ch + 1]?.trim() : undefined
    if (name && next && /left$|\bL$/i.test(name) && /right$|\bR$/i.test(next) && name.replace(SIDE, '') === next.replace(SIDE, '')) {
      const label = name.replace(SIDE, '')
      out.push({ id: `p${out.length + 1}`, label, kind: kindFromName(label), left: ch, right: ch + 1 })
      ch++
      continue
    }
    const label = name || `Input ${ch + 1}`
    out.push({ id: `p${out.length + 1}`, label, kind: name ? kindFromName(name) : 'other', left: ch, right: null })
  }
  return out
}

export function nextAssignmentId(list: readonly StudioAssignment[]): string {
  let n = list.length + 1
  while (list.some((a) => a.id === `p${n}`)) n++
  return `p${n}`
}

/** Keep manual names, pairs and removals; add only newly discovered inputs. */
export function resizeMapping(list: StudioAssignment[], previous: number, count: number): StudioAssignment[] {
  const kept = list.filter((a) => a.left < count && (a.right === null || a.right < count))
  if (!kept.length) return defaultAssignments(count)
  for (let ch = previous; ch < count && kept.length < MAX_STUDIO_PARTS; ch++) {
    kept.push({ id: nextAssignmentId(kept), label: `Input ${ch + 1}`, kind: 'other', left: ch, right: null })
  }
  return kept
}

export function describeAssignmentChannels(a: Pick<StudioAssignment, 'left' | 'right'>): string {
  return a.right === null ? `input ${a.left + 1}` : `inputs ${a.left + 1} and ${a.right + 1} (stereo)`
}

/** A plain-language problem with the mapping, or null when it can be used. */
export function mappingProblem(list: readonly StudioAssignment[], channels: number): string | null {
  if (list.length === 0) return 'Add at least one instrument.'
  if (list.length > MAX_STUDIO_PARTS) return `Use at most ${MAX_STUDIO_PARTS} instruments.`
  for (const [i, a] of list.entries()) {
    const name = a.label.trim() || `Instrument ${i + 1}`
    if (!a.label.trim()) return `Instrument ${i + 1} needs a name.`
    if (!STUDIO_KINDS.includes(a.kind)) return `Choose how "${name}" is shown.`
    if (a.left < 0 || a.left >= channels || (a.right !== null && (a.right < 0 || a.right >= channels)))
      return `"${name}" uses an input this device does not have (it has ${channels}).`
    if (a.right === a.left) return `"${name}" uses the same input twice. Choose a mono input or two different inputs.`
  }
  return null
}

export function assignmentDescriptor(a: StudioAssignment): StemDescriptor {
  return { id: a.id, kind: a.kind, label: a.label.trim() || STEM_LABELS[a.kind] }
}
