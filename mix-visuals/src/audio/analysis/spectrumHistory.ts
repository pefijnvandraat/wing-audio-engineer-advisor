import { SPECTRUM_FLOOR_DB } from './spectrum'

/**
 * Time history for the Spectrum waterfall.
 *
 * One slice every SLICE_SECONDS of AUDIO time (the playback position, or the
 * elapsed time of a live input), never one per drawn frame, so the time axis
 * shows real seconds even when the frame rate drops. Each slice keeps the
 * calibrated spectrum of every signal as log-frequency columns.
 */
export const SLICE_SECONDS = 0.05
export const HISTORY_MIN_SECONDS = 2
export const HISTORY_MAX_SECONDS = 10
export const HISTORY_DEFAULT_SECONDS = 5
export const HISTORY_COLUMNS = 192
/**
 * The bridge supplies intermittent measurements. Never fill gaps by repeating
 * a later reading: missing intervals remain empty.
 */
export const MAX_FILL_SECONDS = 0
const MAX_FILL = Math.round(MAX_FILL_SECONDS / SLICE_SECONDS)

export type HistoryEvent = 'none' | 'added' | 'cleared'

/** Serial number of the slice that holds this audio time. */
export function sliceSerial(time: number): number {
  return Math.floor(time / SLICE_SECONDS + 1e-6)
}

export class SpectrumHistory {
  /** Enough slices for the longest history, plus the newest one at "now". */
  readonly capacity = Math.round(HISTORY_MAX_SECONDS / SLICE_SECONDS) + 1
  private readonly data: Float32Array<ArrayBuffer>
  private readonly serials: Float64Array<ArrayBuffer>
  private readonly views: Float32Array<ArrayBuffer>[] = []
  private readonly stride: number
  private newestSerial = -1
  private lastTime: number | null = null
  private lastMarker: number | null = null
  /** How often the history was cleared by a seek, restart or time jump. */
  clears = 0

  constructor(
    readonly signals: number,
    readonly columns = HISTORY_COLUMNS,
  ) {
    this.stride = signals * columns
    this.data = new Float32Array(this.capacity * this.stride).fill(SPECTRUM_FLOOR_DB)
    this.serials = new Float64Array(this.capacity).fill(-1)
    for (let slot = 0; slot < this.capacity; slot++) {
      for (let s = 0; s < signals; s++) {
        const start = slot * this.stride + s * columns
        this.views.push(this.data.subarray(start, start + columns))
      }
    }
  }

  /** Serial of the newest slice, or null when empty. */
  get newest(): number | null {
    return this.newestSerial >= 0 ? this.newestSerial : null
  }

  /** Number of slices still held, at most `capacity`. */
  get size(): number {
    let n = 0
    for (let k = Math.max(0, this.newestSerial - this.capacity + 1); k <= this.newestSerial; k++) if (this.has(k)) n++
    return n
  }

  clear(): void {
    this.serials.fill(-1)
    this.newestSerial = -1
    this.clears++
  }

  has(serial: number): boolean {
    return serial >= 0 && serial > this.newestSerial - this.capacity && this.serials[serial % this.capacity] === serial
  }

  /** Columns of one signal in one slice. Only valid when `has(serial)`. */
  slice(serial: number, signal: number): Float32Array {
    return this.views[(serial % this.capacity) * this.signals + signal]
  }

  /**
   * Call once per drawn frame with the audio clock. `marker` must change on every
   * seek or restart. While `running`, adds a slice whenever audio time reaches the
   * next SLICE_SECONDS step; `write` fills each signal's columns for it. While
   * not running nothing is added, so the picture stands still.
   */
  advance(time: number, running: boolean, marker: number, write: (signal: number, out: Float32Array) => void): HistoryEvent {
    let event: HistoryEvent = 'none'
    const last = this.lastTime
    const seeked = this.lastMarker !== null && marker !== this.lastMarker
    // Time only goes back after a restart or seek. Seeks while paused are caught by the
    // marker: the paused position itself may settle a few ms away from the last frame.
    const jumped = running && last !== null && time < last - 1e-3
    if (seeked || jumped) {
      this.clear()
      event = 'cleared'
    }
    this.lastMarker = marker
    this.lastTime = time
    if (!running) return event
    const serial = sliceSerial(time)
    if (serial <= this.newestSerial) return event
    const slot = serial % this.capacity
    for (let s = 0; s < this.signals; s++) write(s, this.views[slot * this.signals + s])
    this.serials[slot] = serial
    const first = this.newestSerial < 0 ? serial : Math.max(this.newestSerial + 1, serial - MAX_FILL)
    for (let k = first; k < serial; k++) {
      const to = k % this.capacity
      this.data.copyWithin(to * this.stride, slot * this.stride, (slot + 1) * this.stride)
      this.serials[to] = k
    }
    this.newestSerial = serial
    return event === 'cleared' ? event : 'added'
  }

  /**
   * Loudest value per output column over the slices `from..to` that exist, with
   * the stored columns reduced to `count` (also by their loudest value, so short
   * peaks survive), written from `out[offset]`. Returns false when none of those
   * slices exist.
   */
  combine(from: number, to: number, signal: number, out: Float32Array, count: number, offset = 0): boolean {
    let found = false
    const n = this.columns
    for (let k = Math.max(0, from); k <= to; k++) {
      if (!this.has(k)) continue
      const src = this.slice(k, signal)
      for (let c = 0; c < count; c++) {
        const lo = Math.floor((c * n) / count)
        const hi = Math.max(lo + 1, Math.floor(((c + 1) * n) / count))
        let max = src[lo]
        for (let i = lo + 1; i < hi; i++) if (src[i] > max) max = src[i]
        out[offset + c] = found ? Math.max(out[offset + c], max) : max
      }
      found = true
    }
    return found
  }
}

export type WaterfallColour = 'loudest' | 'parts' | 'level'

export interface WaterfallPart {
  id: string
  label: string
  color: string
  visible: boolean
}

/**
 * What the waterfall may honestly show. Parts only appear when the source has
 * at least two genuine parts; a full mix alone is never split into invented
 * instruments.
 */
export type WaterfallPlan<P extends WaterfallPart = WaterfallPart> =
  | { kind: 'loudest'; parts: P[] }
  | { kind: 'parts'; parts: P[] }
  | { kind: 'single'; color: string; label: string }
  | { kind: 'level'; label: string }

export function waterfallPlan<P extends WaterfallPart>(
  colour: WaterfallColour,
  parts: P[],
  selected: { id: string; label: string },
  mix: { id: string; color: string; label: string },
): WaterfallPlan<P> {
  const split = parts.length >= 2 && selected.id === mix.id
  const part = parts.length >= 2 ? parts.find((p) => p.id === selected.id) : undefined
  if (colour === 'level') return { kind: 'level', label: selected.label }
  if (split) return colour === 'loudest' ? { kind: 'loudest', parts } : { kind: 'parts', parts }
  if (part) return { kind: 'single', color: part.color, label: part.label }
  return { kind: 'single', color: mix.color, label: mix.label }
}
