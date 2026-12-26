/**
 * Binary messages between the page and the local service (all little-endian
 * float32). They match backend/live/protocol.py.
 *
 *  MU3A  page -> service   Live AI input:   magic, frames u32, start frame f64, interleaved stereo
 *  MU3S  service -> page   Live AI result:  magic, frames u32, groups u32, seq u32, start s f64,
 *                                           skipped s f64, then planar groups (group, channel, frame)
 *  MU3B  service -> page   Bridge audio:    magic, channels u32, frames u32, seq u32, interleaved
 */

const AI_INPUT_HEADER = 16
const AI_OUTPUT_HEADER = 32
const BRIDGE_HEADER = 16

function magicOf(view: DataView): string {
  return String.fromCharCode(view.getUint8(0), view.getUint8(1), view.getUint8(2), view.getUint8(3))
}

function writeMagic(view: DataView, magic: string): void {
  for (let i = 0; i < 4; i++) view.setUint8(i, magic.charCodeAt(i))
}

export function encodeInputBlock(startFrame: number, left: Float32Array, right: Float32Array): ArrayBuffer {
  const frames = left.length
  const buffer = new ArrayBuffer(AI_INPUT_HEADER + frames * 8)
  const view = new DataView(buffer)
  writeMagic(view, 'MU3A')
  view.setUint32(4, frames, true)
  view.setFloat64(8, startFrame, true)
  const body = new Float32Array(buffer, AI_INPUT_HEADER, frames * 2)
  for (let i = 0; i < frames; i++) {
    body[2 * i] = left[i]
    body[2 * i + 1] = right[i]
  }
  return buffer
}

export interface OutputChunk {
  seq: number
  /** Start of this chunk on the input timeline (seconds after the first input sample). */
  startSeconds: number
  /** Input the service skipped because separation fell behind. */
  skippedSeconds: number
  frames: number
  /** groups[g] = [left, right]. Group 0 is the input itself, then one group per source. */
  groups: [Float32Array, Float32Array][]
}

export function decodeOutputChunk(data: ArrayBuffer): OutputChunk {
  if (data.byteLength < AI_OUTPUT_HEADER) throw new Error('The AI result is too short.')
  const view = new DataView(data)
  if (magicOf(view) !== 'MU3S') throw new Error('The AI result has an unknown format.')
  const frames = view.getUint32(4, true)
  const count = view.getUint32(8, true)
  const seq = view.getUint32(12, true)
  const startSeconds = view.getFloat64(16, true)
  const skippedSeconds = view.getFloat64(24, true)
  if (data.byteLength !== AI_OUTPUT_HEADER + count * 2 * frames * 4) throw new Error('The AI result size does not match its header.')
  const groups: [Float32Array, Float32Array][] = []
  for (let g = 0; g < count; g++) {
    const base = AI_OUTPUT_HEADER + g * 2 * frames * 4
    groups.push([new Float32Array(data, base, frames), new Float32Array(data, base + frames * 4, frames)])
  }
  return { seq, startSeconds, skippedSeconds, frames, groups }
}

export interface BridgeBlock {
  seq: number
  /** One array per channel. */
  channels: Float32Array[]
}

export function decodeBridgeBlock(data: ArrayBuffer): BridgeBlock {
  if (data.byteLength < BRIDGE_HEADER) throw new Error('The bridge audio block is too short.')
  const view = new DataView(data)
  if (magicOf(view) !== 'MU3B') throw new Error('The bridge audio block has an unknown format.')
  const count = view.getUint32(4, true)
  const frames = view.getUint32(8, true)
  const seq = view.getUint32(12, true)
  if (count < 1 || data.byteLength !== BRIDGE_HEADER + count * frames * 4)
    throw new Error('The bridge audio block size does not match its header.')
  const interleaved = new Float32Array(data, BRIDGE_HEADER, count * frames)
  const channels = Array.from({ length: count }, () => new Float32Array(frames))
  for (let i = 0; i < frames; i++) {
    for (let c = 0; c < count; c++) channels[c][i] = interleaved[i * count + c]
  }
  return { seq, channels }
}

/** Test helpers: the formats the service sends. */
export function encodeOutputChunk(seq: number, startSeconds: number, skippedSeconds: number, groups: [Float32Array, Float32Array][]): ArrayBuffer {
  const frames = groups[0]?.[0].length ?? 0
  const buffer = new ArrayBuffer(AI_OUTPUT_HEADER + groups.length * 2 * frames * 4)
  const view = new DataView(buffer)
  writeMagic(view, 'MU3S')
  view.setUint32(4, frames, true)
  view.setUint32(8, groups.length, true)
  view.setUint32(12, seq, true)
  view.setFloat64(16, startSeconds, true)
  view.setFloat64(24, skippedSeconds, true)
  groups.forEach(([l, r], g) => {
    const base = AI_OUTPUT_HEADER + g * 2 * frames * 4
    new Float32Array(buffer, base, frames).set(l)
    new Float32Array(buffer, base + frames * 4, frames).set(r)
  })
  return buffer
}

export function encodeBridgeBlock(seq: number, channels: Float32Array[]): ArrayBuffer {
  const count = channels.length
  const frames = channels[0]?.length ?? 0
  const buffer = new ArrayBuffer(BRIDGE_HEADER + count * frames * 4)
  const view = new DataView(buffer)
  writeMagic(view, 'MU3B')
  view.setUint32(4, count, true)
  view.setUint32(8, frames, true)
  view.setUint32(12, seq, true)
  const body = new Float32Array(buffer, BRIDGE_HEADER, count * frames)
  for (let i = 0; i < frames; i++) for (let c = 0; c < count; c++) body[i * count + c] = channels[c][i]
  return buffer
}
