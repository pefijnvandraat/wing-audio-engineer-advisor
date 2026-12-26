import { OrthographicCamera, Vector3 } from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { type FftSpectrum, freqToPosition, SPECTRUM_MIN_HZ, type SpectrumChannels } from '../audio/analysis/spectrum'
import { SLICE_SECONDS, type SpectrumHistory, type WaterfallPart, type WaterfallPlan } from '../audio/analysis/spectrumHistory'

export type WaterfallStyle = 'lines' | 'mountain' | 'sonogram'

export interface WaterfallLayer extends WaterfallPart {
  /** Position of the signal in the history. */
  index: number
}

export interface WaterfallInput {
  history: SpectrumHistory
  plan: WaterfallPlan<WaterfallLayer>
  /** History index of the signal that sets the height: the full mix, or the one signal shown. */
  heightIndex: number
  /** Live spectrum of the selected signal, for peak hold, left/right and the inspect marker. */
  selected: FftSpectrum
  style: WaterfallStyle
  seconds: number
  channels: SpectrumChannels
  hold: boolean
  inspectHz: number
  glow: number
}

export interface WaterfallStats {
  style: WaterfallStyle
  /** 0 = full detail. Raised automatically when drawing is too slow. */
  level: number
  columns: number
  rows: number
  /** Slices combined into one drawn row. */
  step: number
  /** Age in seconds of the oldest drawn row. */
  oldest: number | null
  /** Level of the newest row at the inspected frequency. */
  frontDb: number | null
  /** Part that is loudest at the inspected frequency in the newest row (loudest-part colouring). */
  inspectOwner: string | null
  /** Share of the audible columns of the newest row that each part leads. */
  frontShare: Record<string, number>
  /** Screen position of the front edge, from 20 Hz to the top frequency, in CSS pixels. */
  front: [number, number, number, number]
}

type Pen = CanvasRenderingContext2D
interface Point {
  x: number
  y: number
}

const DEPTH = 0.72
const HEIGHT = 0.42
/** Most a tall chart is stretched upwards to fill spare height. */
const MAX_STRETCH = 2
const TOP_DB = 0
const BOTTOM_DB = -120
/** Below this the full mix is too quiet to say which part leads. */
export const QUIET_DB = -100
/** Quiet columns and hidden parts. */
export const HIDDEN_GREY = '#64748b'
const GREY = HIDDEN_GREY
const GOLD = '#ffe272'
const LEFT = '#38bdf8'
const RIGHT = '#f472b6'
const FREQ_TICKS = [20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000]
const DECADES = new Set([100, 1000, 10000])
const LIGHT = new Vector3(-0.45, 0.78, 0.45).normalize()
const SHADES = 6
const LEVEL_ALPHA = [0.38, 0.58, 0.8, 1]
const AGE_ALPHA = [1, 0.72, 0.5, 0.34]

interface Detail {
  columns: number
  rows: number
}

/** Detail levels per style, from full to lightest. */
const DETAIL: Record<WaterfallStyle, Detail[]> = {
  lines: [
    { columns: 192, rows: 56 },
    { columns: 144, rows: 44 },
    { columns: 112, rows: 34 },
    { columns: 80, rows: 26 },
  ],
  mountain: [
    { columns: 128, rows: 44 },
    { columns: 96, rows: 36 },
    { columns: 72, rows: 28 },
    { columns: 56, rows: 22 },
  ],
  sonogram: [
    { columns: 192, rows: 1000 },
    { columns: 160, rows: 1000 },
    { columns: 128, rows: 1000 },
    { columns: 96, rows: 1000 },
  ],
}

const HOME: Record<WaterfallStyle, { azimuth: number; polar: number }> = {
  lines: { azimuth: 0.62, polar: 0.92 },
  mountain: { azimuth: 0.55, polar: 0.82 },
  sonogram: { azimuth: 0.1, polar: 0.3 },
}

/** Narrow charts lean the time axis less, so the frequency axis gets more of the width. */
const NARROW_HOME: Record<WaterfallStyle, { azimuth: number; polar: number }> = {
  lines: { azimuth: 0.3, polar: 0.86 },
  mountain: { azimuth: 0.3, polar: 0.8 },
  sonogram: { azimuth: 0.06, polar: 0.3 },
}
const NARROW = 520

/** Height 0..1 of a level on the 0 to -120 dBFS axis. */
export function levelHeight(db: number): number {
  return Math.min(1, Math.max(0, (db - BOTTOM_DB) / (TOP_DB - BOTTOM_DB)))
}

function rgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1, 7), 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

function hex([r, g, b]: [number, number, number]): string {
  return `#${((1 << 24) | (r << 16) | (g << 8) | b).toString(16).slice(1)}`
}

const HEAT_STOPS: [number, [number, number, number]][] = [
  [0, [8, 10, 40]],
  [0.22, [52, 16, 110]],
  [0.42, [138, 34, 130]],
  [0.6, [222, 73, 104]],
  [0.76, [252, 141, 89]],
  [0.9, [253, 214, 120]],
  [1, [252, 253, 191]],
]

function heatAt(t: number): [number, number, number] {
  let i = 1
  while (i < HEAT_STOPS.length - 1 && HEAT_STOPS[i][0] < t) i++
  const [t0, a] = HEAT_STOPS[i - 1]
  const [t1, b] = HEAT_STOPS[i]
  const k = Math.min(1, Math.max(0, (t - t0) / (t1 - t0)))
  return [0, 1, 2].map((j) => Math.round(a[j] + (b[j] - a[j]) * k)) as [number, number, number]
}

/** Heat-map colours for the level colouring, from -120 dBFS (dark) to 0 dBFS (bright). */
export const HEAT = Array.from({ length: 32 }, (_, i) => heatAt(i / 31))
const HEAT_HEX = HEAT.map(hex)
export const HEAT_GRADIENT = `linear-gradient(to right, ${HEAT_STOPS.map(([t, c]) => `${hex(c)} ${t * 100}%`).join(', ')})`

function heatIndex(db: number): number {
  return Math.round(levelHeight(db) * (HEAT.length - 1))
}

function levelBucket(db: number): number {
  return db < -90 ? 0 : db < -70 ? 1 : db < -45 ? 2 : 3
}

/** Brightness of a level for the sonogram: dark at -100 dBFS, full at -20 dBFS, with more contrast near the top. */
function intensity(db: number): number {
  return Math.min(1, Math.max(0, (db + 100) / 80)) ** 1.5
}

/**
 * The waterfall: the newest spectrum at the front, older ones further back.
 * Frequency runs left to right, level upwards and time backwards. Drawn into
 * the existing 2D chart canvas with an oblique projection, so there is no
 * second WebGL context. The orbit controls only supply the view angles and zoom.
 */
export class SpectrumScene {
  private readonly camera = new OrthographicCamera(-1, 1, 1, -1, 0.1, 100)
  readonly controls: OrbitControls
  private style: WaterfallStyle
  private readonly levels: Record<WaterfallStyle, number> = { lines: 0, mountain: 0, sonogram: 0 }
  private slow = 0
  private fast = 0
  private o: Point = { x: 0, y: 0 }
  private F: Point = { x: 0, y: 0 }
  private A: Point = { x: 0, y: 0 }
  private T: Point = { x: 0, y: 0 }
  private values = new Float32Array(0)
  private ok = new Uint8Array(0)
  private owners = new Int16Array(0)
  private rowCount = 0
  private step = 1
  private cols = 1
  private sliceCount = 1
  private needs = 1
  private narrow = false
  private atHome = true
  private readonly overlay = new Float32Array(256)
  private readonly shadeCache = new Map<string, string[]>()
  private image: { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D; data: ImageData } | null = null
  stats: WaterfallStats | null = null

  constructor(canvas: HTMLCanvasElement, style: WaterfallStyle) {
    this.style = style
    this.controls = new OrbitControls(this.camera, canvas)
    // Keep vertical swipes available to reach the controls below the chart.
    canvas.style.touchAction = 'pan-y'
    this.controls.enablePan = false
    // Keep "now" at the front and the time axis on the right.
    this.controls.minAzimuthAngle = 0.05
    this.controls.maxAzimuthAngle = 1.3
    this.controls.minPolarAngle = 0.12
    this.controls.maxPolarAngle = 1.45
    this.controls.minZoom = 0.7
    this.controls.maxZoom = 3
    this.controls.addEventListener('start', () => {
      this.atHome = false
    })
    this.home(style)
  }

  get pose() {
    return { azimuth: this.controls.getAzimuthalAngle(), polar: this.controls.getPolarAngle(), zoom: this.camera.zoom }
  }

  get viewState() {
    return { ...this.pose, atHome: this.atHome }
  }

  restoreView(view: { azimuth: number; polar: number; zoom: number; atHome: boolean }): void {
    this.camera.zoom = view.zoom
    this.camera.updateProjectionMatrix()
    this.controls.target.set(0, 0, 0)
    this.camera.position.set(10 * Math.sin(view.polar) * Math.sin(view.azimuth),
      10 * Math.cos(view.polar), 10 * Math.sin(view.polar) * Math.cos(view.azimuth))
    this.controls.update()
    this.atHome = view.atHome
  }

  markInteraction(): void {
    this.atHome = false
  }

  /** Each style has its own home view; the sonogram is seen from above. */
  setStyle(style: WaterfallStyle): void {
    if (style === this.style) return
    this.style = style
    this.home(style)
  }

  /** Back to the home view of the current style and chart width. */
  resetView(): void {
    this.home(this.style)
  }

  private home(style: WaterfallStyle): void {
    const { azimuth, polar } = (this.narrow ? NARROW_HOME : HOME)[style]
    this.camera.zoom = 1
    this.camera.updateProjectionMatrix()
    this.controls.target.set(0, 0, 0)
    this.camera.position.set(10 * Math.sin(polar) * Math.sin(azimuth), 10 * Math.cos(polar), 10 * Math.sin(polar) * Math.cos(azimuth))
    this.controls.update()
    this.atHome = true
  }

  /**
   * Lowers the detail of the current style when frames take too long, and
   * raises it again after a long run of fast frames.
   */
  adapt(drawMs: number, frameMs: number): void {
    const level = this.levels[this.style]
    if (drawMs > 12 || frameMs > 50) {
      this.fast = 0
      if (++this.slow > 20 && level < 3) {
        this.levels[this.style] = level + 1
        this.slow = 0
      }
    } else {
      this.slow = Math.max(0, this.slow - 1)
      if (drawMs < 4 && frameMs < 25) {
        if (++this.fast > 360 && level > 0) {
          this.levels[this.style] = level - 1
          this.fast = 0
        }
      } else this.fast = 0
    }
  }

  /**
   * Oblique view, as in a classic waterfall plot: the front face keeps frequency
   * level and level upright, so both axes stay readable. Turning sideways leans
   * the time axis, tilting changes how much of the floor and of the height shows.
   */
  private project(width: number, height: number): void {
    const azimuth = this.controls.getAzimuthalAngle()
    const polar = this.controls.getPolarAngle()
    const o = { x: 0, y: 0 }
    const F = { x: 1, y: 0 }
    const A = { x: DEPTH * Math.sin(azimuth), y: DEPTH * Math.cos(polar) * Math.cos(azimuth) }
    const T = { x: 0, y: HEIGHT * Math.sin(polar) }
    let minX = Infinity
    let maxX = -Infinity
    let minY = Infinity
    let maxY = -Infinity
    for (let i = 0; i < 8; i++) {
      const x = o.x + (i & 1) * F.x + ((i >> 1) & 1) * A.x + ((i >> 2) & 1) * T.x
      const y = o.y + (i & 1) * F.y + ((i >> 1) & 1) * A.y + ((i >> 2) & 1) * T.y
      minX = Math.min(minX, x)
      maxX = Math.max(maxX, x)
      minY = Math.min(minY, y)
      maxY = Math.max(maxY, y)
    }
    const narrow = width < 520
    const left = narrow ? 34 : 52
    const right = narrow ? 48 : 86
    const top = 24
    const bottom = narrow ? 38 : 50
    const w = Math.max(1, width - left - right)
    const h = Math.max(1, height - top - bottom)
    const s = Math.min(w / Math.max(1e-6, maxX - minX), h / Math.max(1e-6, maxY - minY)) * this.camera.zoom
    // A tall chart (controls hidden, or a phone held upright) also grows upwards, up to twice its usual height,
    // so it fills the space instead of leaving empty bands. Charts limited by height keep their shape.
    const sy = Math.min((h / Math.max(1e-6, maxY - minY)) * this.camera.zoom, s * MAX_STRETCH)
    const cx = left + w / 2
    const cy = top + h / 2
    const mx = (minX + maxX) / 2
    const my = (minY + maxY) / 2
    this.o = { x: cx + (o.x - mx) * s, y: cy - (o.y - my) * sy }
    this.F = { x: F.x * s, y: -F.y * sy }
    this.A = { x: A.x * s, y: -A.y * sy }
    this.T = { x: T.x * s, y: -T.y * sy }
  }

  /** Screen position of frequency position f, age a (0 = now, 1 = oldest) and height t (0..1). */
  private p(f: number, a: number, t: number): Point {
    return {
      x: this.o.x + f * this.F.x + a * this.A.x + t * this.T.x,
      y: this.o.y + f * this.F.y + a * this.A.y + t * this.T.y,
    }
  }

  private value(r: number, j: number, c: number): number {
    return this.values[(r * this.needs + j) * this.cols + c]
  }

  private age(r: number): number {
    return (r * this.step) / this.sliceCount
  }

  /** Reads the rows to draw from the history: row 0 is now, each row `step` slices older. */
  private gather(input: WaterfallInput, detail: Detail): void {
    const { history, plan } = input
    const sliceCount = Math.max(1, Math.round(input.seconds / SLICE_SECONDS))
    const step = input.style === 'sonogram' ? 1 : Math.max(1, Math.ceil(sliceCount / detail.rows))
    const rows = Math.floor(sliceCount / step) + 1
    const cols = detail.columns
    const ids =
      plan.kind === 'loudest'
        ? [input.heightIndex, ...plan.parts.map((p) => p.index)]
        : plan.kind === 'parts'
          ? plan.parts.map((p) => p.index)
          : [input.heightIndex]
    if (this.values.length < rows * ids.length * cols) this.values = new Float32Array(rows * ids.length * cols)
    if (this.ok.length < rows) this.ok = new Uint8Array(rows)
    if (this.owners.length < rows * cols) this.owners = new Int16Array(rows * cols)
    this.sliceCount = sliceCount
    this.step = step
    this.rowCount = rows
    this.cols = cols
    this.needs = ids.length
    this.ok.fill(0)
    const newest = history.newest
    if (newest === null) return
    const front = Math.floor(newest / step)
    for (let r = 0; r < rows; r++) {
      const from = (front - r) * step
      if (from + step - 1 < 0) break
      const to = Math.min(from + step - 1, newest)
      let any = false
      for (let j = 0; j < ids.length; j++) {
        if (history.combine(from, to, ids[j], this.values, cols, (r * ids.length + j) * cols)) any = true
      }
      this.ok[r] = any ? 1 : 0
      if (!any || plan.kind !== 'loudest') continue
      for (let c = 0; c < cols; c++) {
        let best = 0
        let max = -Infinity
        for (let j = 1; j < ids.length; j++) {
          const db = this.values[(r * ids.length + j) * cols + c]
          if (db > max) {
            max = db
            best = j - 1
          }
        }
        this.owners[r * cols + c] = best
      }
    }
  }

  /** Colours used by this frame; the index of a point comes from `colourIndex`. */
  private palette(plan: WaterfallPlan<WaterfallLayer>): string[] {
    switch (plan.kind) {
      case 'loudest':
        return [...plan.parts.map((p) => (p.visible ? p.color : GREY)), GREY]
      case 'parts':
        return plan.parts.map((p) => p.color)
      case 'single':
        return [plan.color]
      case 'level':
        return HEAT_HEX
    }
  }

  private colourIndex(plan: WaterfallPlan<WaterfallLayer>, r: number, c: number, db: number): number {
    switch (plan.kind) {
      case 'loudest':
        return db < QUIET_DB ? plan.parts.length : this.owners[r * this.cols + c]
      case 'level':
        return heatIndex(db)
      default:
        return 0
    }
  }

  private shade(color: string, s: number): string {
    let list = this.shadeCache.get(color)
    if (!list) {
      const [r, g, b] = rgb(color)
      list = Array.from({ length: SHADES }, (_, i) => {
        const k = 0.16 + (0.84 * i) / (SHADES - 1)
        return `rgb(${Math.round(r * k)},${Math.round(g * k)},${Math.round(b * k)})`
      })
      this.shadeCache.set(color, list)
    }
    return list[s]
  }

  draw(ctx: Pen, width: number, height: number, input: WaterfallInput): void {
    this.setStyle(input.style)
    if (width < NARROW !== this.narrow) {
      this.narrow = width < NARROW
      if (this.atHome) this.home(this.style)
    }
    const level = this.levels[input.style]
    this.project(width, height)
    this.gather(input, DETAIL[input.style][level])
    const topHz = input.selected.topHz
    const palette = this.palette(input.plan)
    const bg = ctx.createRadialGradient(width / 2, height / 2, 0, width / 2, height / 2, width * 0.61)
    bg.addColorStop(0, '#141a3e')
    bg.addColorStop(1, '#060511')
    ctx.fillStyle = bg
    ctx.fillRect(0, 0, width, height)
    ctx.lineJoin = 'round'
    this.drawFloor(ctx, input, topHz, palette)
    if (input.style === 'lines') this.drawLines(ctx, input.plan, palette)
    else if (input.style === 'mountain') this.drawMountain(ctx, input.plan, palette)
    this.drawFront(ctx, input, palette)
    this.drawOverlays(ctx, input)
    this.drawLabels(ctx, input, topHz)
    this.measure(input, level)
  }

  private segment(ctx: Pen, a: Point, b: Point, color: string, width = 1): void {
    ctx.beginPath()
    ctx.moveTo(a.x, a.y)
    ctx.lineTo(b.x, b.y)
    ctx.strokeStyle = color
    ctx.lineWidth = width
    ctx.stroke()
  }

  private drawFloor(ctx: Pen, input: WaterfallInput, topHz: number, palette: string[]): void {
    const corners = [this.p(0, 0, 0), this.p(1, 0, 0), this.p(1, 1, 0), this.p(0, 1, 0)]
    ctx.beginPath()
    for (const q of corners) ctx.lineTo(q.x, q.y)
    ctx.closePath()
    ctx.fillStyle = '#0b1130d0'
    ctx.fill()
    if (input.style === 'sonogram') this.drawSonogram(ctx, input.plan, palette)
    ctx.strokeStyle = '#8ea4ff40'
    ctx.lineWidth = 1
    ctx.stroke()
    for (const hz of FREQ_TICKS) {
      if (hz > topHz * 1.001) continue
      const f = freqToPosition(hz, SPECTRUM_MIN_HZ, topHz)
      this.segment(ctx, this.p(f, 0, 0), this.p(f, 1, 0), DECADES.has(hz) ? '#9fb4ff30' : '#9fb4ff17')
    }
    for (let s = 1; s <= input.seconds; s++) this.segment(ctx, this.p(0, s / input.seconds, 0), this.p(1, s / input.seconds, 0), '#9fb4ff17')
    // Level grid on the left wall, so heights can be read at any depth.
    if (Math.hypot(this.T.x, this.T.y) > 24) {
      for (const db of [0, -30, -60, -90]) {
        const t = levelHeight(db)
        this.segment(ctx, this.p(0, 0, t), this.p(0, 1, t), '#9fb4ff18')
      }
      this.segment(ctx, this.p(0, 1, 0), this.p(0, 1, 1), '#9fb4ff24')
    }
  }

  /** Adds row `r` of signal `j` as one polyline. */
  private trace(path: Path2D, r: number, j: number, a: number): void {
    const { o, F, A, T } = this
    const cols = this.cols
    const ax = o.x + a * A.x
    const ay = o.y + a * A.y
    for (let c = 0; c < cols; c++) {
      const f = (c + 0.5) / cols
      const t = levelHeight(this.value(r, j, c))
      const x = ax + f * F.x + t * T.x
      const y = ay + f * F.y + t * T.y
      if (c === 0) path.moveTo(x, y)
      else path.lineTo(x, y)
    }
  }

  /** Adds row `r` split into runs of one colour. Keys combine colour, level and age band. */
  private traceColoured(plan: WaterfallPlan<WaterfallLayer>, r: number, band: number, get: (key: number) => Path2D): void {
    const { o, F, A, T } = this
    const cols = this.cols
    const a = this.age(r)
    const ax = o.x + a * A.x
    const ay = o.y + a * A.y
    let current = -1
    let path: Path2D | null = null
    for (let c = 0; c < cols; c++) {
      const db = this.value(r, 0, c)
      const f = (c + 0.5) / cols
      const t = levelHeight(db)
      const x = ax + f * F.x + t * T.x
      const y = ay + f * F.y + t * T.y
      const lb = plan.kind === 'level' ? 3 : levelBucket(db)
      const key = (((this.colourIndex(plan, r, c, db) << 2) | lb) << 2) | band
      path?.lineTo(x, y)
      if (key !== current) {
        path = get(key)
        path.moveTo(x, y)
        current = key
      }
    }
  }

  private drawLines(ctx: Pen, plan: WaterfallPlan<WaterfallLayer>, palette: string[]): void {
    const paths = new Map<number, Path2D>()
    const get = (key: number) => {
      let path = paths.get(key)
      if (!path) {
        path = new Path2D()
        paths.set(key, path)
      }
      return path
    }
    for (let r = this.rowCount - 1; r >= 1; r--) {
      if (!this.ok[r]) continue
      const band = Math.min(3, Math.floor(this.age(r) * 4))
      if (plan.kind === 'parts') {
        plan.parts.forEach((part, j) => {
          if (part.visible) this.trace(get((((j << 2) | 3) << 2) | band), r, j, this.age(r))
        })
      } else this.traceColoured(plan, r, band, get)
    }
    ctx.lineWidth = 1
    for (const [key, path] of paths) {
      ctx.globalAlpha = LEVEL_ALPHA[(key >> 2) & 3] * AGE_ALPHA[key & 3] * (plan.kind === 'parts' ? 0.75 : 1)
      ctx.strokeStyle = palette[key >> 4]
      ctx.stroke(path)
    }
    ctx.globalAlpha = 1
  }

  private drawMountain(ctx: Pen, plan: WaterfallPlan<WaterfallLayer>, palette: string[]): void {
    if (plan.kind === 'parts') {
      this.drawCurtains(ctx, plan.parts)
      return
    }
    const { o, F, A, T } = this
    const cols = this.cols
    const df = 1 / cols
    const level = plan.kind === 'level'
    for (let r = this.rowCount - 1; r >= 1; r--) {
      if (!this.ok[r] || !this.ok[r - 1]) continue
      const a1 = this.age(r)
      const a0 = this.age(r - 1)
      const dz = (a1 - a0) * DEPTH
      const paths = new Map<number, Path2D>()
      for (let c = 0; c < cols - 1; c++) {
        const d00 = this.value(r - 1, 0, c)
        const h00 = levelHeight(d00)
        const h01 = levelHeight(this.value(r - 1, 0, c + 1))
        const h10 = levelHeight(this.value(r, 0, c))
        const h11 = levelHeight(this.value(r, 0, c + 1))
        // Light the height field y = HEIGHT * h(x, z); z grows towards the front.
        const gx = ((h01 - h00) * HEIGHT) / df
        const gz = ((h00 - h10) * HEIGHT) / dz
        const lit = Math.max(0, (-gx * LIGHT.x + LIGHT.y - gz * LIGHT.z) / Math.hypot(gx, 1, gz))
        const bright = level ? 0.45 + 0.55 * lit : (0.25 + 0.75 * lit) * (0.45 + 0.55 * h00)
        const s = Math.min(SHADES - 1, Math.max(0, Math.round(bright * (SHADES - 1))))
        const key = this.colourIndex(plan, r - 1, c, d00) * SHADES + s
        let path = paths.get(key)
        if (!path) {
          path = new Path2D()
          paths.set(key, path)
        }
        const f0 = (c + 0.5) * df
        const f1 = f0 + df
        path.moveTo(o.x + f0 * F.x + a0 * A.x + h00 * T.x, o.y + f0 * F.y + a0 * A.y + h00 * T.y)
        path.lineTo(o.x + f1 * F.x + a0 * A.x + h01 * T.x, o.y + f1 * F.y + a0 * A.y + h01 * T.y)
        path.lineTo(o.x + f1 * F.x + a1 * A.x + h11 * T.x, o.y + f1 * F.y + a1 * A.y + h11 * T.y)
        path.lineTo(o.x + f0 * F.x + a1 * A.x + h10 * T.x, o.y + f0 * F.y + a1 * A.y + h10 * T.y)
        path.closePath()
      }
      for (const [key, path] of paths) {
        const fill = this.shade(palette[Math.floor(key / SHADES)], key % SHADES)
        ctx.fillStyle = fill
        ctx.fill(path)
        // A hairline in the same colour closes the seams between neighbouring cells.
        ctx.strokeStyle = fill
        ctx.lineWidth = 0.6
        ctx.stroke(path)
      }
    }
  }

  /** One see-through mountain per part: each row is a filled slice in the part's colour. */
  private drawCurtains(ctx: Pen, parts: WaterfallLayer[]): void {
    for (let r = this.rowCount - 1; r >= 0; r--) {
      if (!this.ok[r]) continue
      const a = this.age(r)
      const fade = AGE_ALPHA[Math.min(3, Math.floor(a * 4))]
      const start = this.p(0.5 / this.cols, a, 0)
      const end = this.p(1 - 0.5 / this.cols, a, 0)
      parts.forEach((part, j) => {
        if (!part.visible) return
        const path = new Path2D()
        path.moveTo(start.x, start.y)
        this.trace(path, r, j, a)
        path.lineTo(end.x, end.y)
        ctx.fillStyle = part.color
        ctx.globalAlpha = 0.11 * fade
        ctx.fill(path)
        ctx.strokeStyle = part.color
        ctx.globalAlpha = 0.55 * fade
        ctx.lineWidth = 1
        ctx.stroke(path)
      })
    }
    ctx.globalAlpha = 1
  }

  /** The whole history as an image on the floor: frequency across, time from the back (top) to now (front). */
  private drawSonogram(ctx: Pen, plan: WaterfallPlan<WaterfallLayer>, palette: string[]): void {
    const rows = this.rowCount
    const cols = this.cols
    if (!this.image || this.image.data.width !== cols || this.image.data.height !== rows) {
      const canvas = document.createElement('canvas')
      canvas.width = cols
      canvas.height = rows
      const c2d = canvas.getContext('2d')
      if (!c2d) return
      this.image = { canvas, ctx: c2d, data: c2d.createImageData(cols, rows) }
    }
    const { canvas, ctx: c2d, data } = this.image
    const px = data.data
    const colours = palette.map(rgb)
    const parts = plan.kind === 'parts' ? plan.parts : []
    for (let r = 0; r < rows; r++) {
      const y = rows - 1 - r
      for (let c = 0; c < cols; c++) {
        const i = (y * cols + c) * 4
        if (!this.ok[r]) {
          px[i + 3] = 0
          continue
        }
        let R = 0
        let G = 0
        let B = 0
        if (plan.kind === 'parts') {
          for (let j = 0; j < parts.length; j++) {
            if (!parts[j].visible) continue
            const k = intensity(this.value(r, j, c)) * 0.85
            R += colours[j][0] * k
            G += colours[j][1] * k
            B += colours[j][2] * k
          }
        } else {
          const db = this.value(r, 0, c)
          const [cr, cg, cb] = colours[this.colourIndex(plan, r, c, db)]
          const k = plan.kind === 'level' ? 1 : intensity(db)
          R = cr * k
          G = cg * k
          B = cb * k
        }
        px[i] = Math.min(255, R)
        px[i + 1] = Math.min(255, G)
        px[i + 2] = Math.min(255, B)
        px[i + 3] = 255
      }
    }
    c2d.putImageData(data, 0, 0)
    const corner = this.p(0, 1, 0)
    const base = ctx.getTransform()
    ctx.save()
    ctx.setTransform(base.multiply(new DOMMatrix([this.F.x / cols, this.F.y / cols, -this.A.x / rows, -this.A.y / rows, corner.x, corner.y])))
    ctx.imageSmoothingEnabled = true
    ctx.drawImage(canvas, 0, 0)
    ctx.restore()
  }

  /** The newest row, drawn last and strongest. */
  private drawFront(ctx: Pen, input: WaterfallInput, palette: string[]): void {
    if (!this.ok[0]) return
    const { plan } = input
    if (plan.kind === 'parts') {
      plan.parts.forEach((part, j) => {
        if (!part.visible) return
        const path = new Path2D()
        this.trace(path, 0, j, 0)
        ctx.strokeStyle = part.color
        ctx.lineWidth = 1.8
        ctx.stroke(path)
      })
      return
    }
    if (input.style === 'mountain') {
      // A solid front face, so the landscape reads as a cut-through.
      const skirt = new Path2D()
      const start = this.p(0.5 / this.cols, 0, 0)
      const end = this.p(1 - 0.5 / this.cols, 0, 0)
      skirt.moveTo(start.x, start.y)
      this.trace(skirt, 0, 0, 0)
      skirt.lineTo(end.x, end.y)
      ctx.fillStyle = '#0a0f26e6'
      ctx.fill(skirt)
    }
    const paths = new Map<number, Path2D>()
    this.traceColoured(plan, 0, 0, (key) => {
      let path = paths.get(key)
      if (!path) {
        path = new Path2D()
        paths.set(key, path)
      }
      return path
    })
    for (const [key, path] of paths) {
      const color = palette[key >> 4]
      if (input.glow > 0) {
        ctx.globalAlpha = 0.22
        ctx.strokeStyle = color
        ctx.lineWidth = 2 + input.glow * 3
        ctx.stroke(path)
      }
      ctx.globalAlpha = Math.max(0.7, LEVEL_ALPHA[(key >> 2) & 3])
      ctx.strokeStyle = color
      ctx.lineWidth = 2
      ctx.stroke(path)
    }
    ctx.globalAlpha = 1
  }

  /** Live readings of the selected signal on the front plane: left/right, peak hold and the inspect marker. */
  private drawOverlays(ctx: Pen, input: WaterfallInput): void {
    const sel = input.selected
    const count = Math.min(this.overlay.length, this.cols)
    const curve = (values: Float32Array, color: string, width: number, alpha = 1) => {
      sel.columns(values, count, this.overlay, SPECTRUM_MIN_HZ, sel.topHz)
      ctx.beginPath()
      for (let c = 0; c < count; c++) {
        const q = this.p((c + 0.5) / count, 0, levelHeight(this.overlay[c]))
        if (c === 0) ctx.moveTo(q.x, q.y)
        else ctx.lineTo(q.x, q.y)
      }
      ctx.globalAlpha = alpha
      ctx.strokeStyle = color
      ctx.lineWidth = width
      ctx.stroke()
      ctx.globalAlpha = 1
    }
    if (input.channels === 'split' && sel.rightDb) {
      curve(sel.leftDb, LEFT, 1.5)
      curve(sel.rightDb, RIGHT, 1.5)
    }
    if (input.hold) curve(sel.holdDb, '#ffffff', 0.9, 0.6)
    const f = Math.min(1, Math.max(0, freqToPosition(input.inspectHz, SPECTRUM_MIN_HZ, sel.topHz)))
    ctx.setLineDash([3, 3])
    this.segment(ctx, this.p(f, 0, 0), this.p(f, 0, 1), GOLD)
    ctx.setLineDash([])
    const dot = this.p(f, 0, levelHeight(sel.levelAt(input.inspectHz)))
    ctx.beginPath()
    ctx.arc(dot.x, dot.y, 3, 0, Math.PI * 2)
    ctx.fillStyle = GOLD
    ctx.fill()
  }

  private drawLabels(ctx: Pen, input: WaterfallInput, topHz: number): void {
    ctx.font = '11px system-ui, sans-serif'
    ctx.fillStyle = '#ced9ef'
    ctx.textBaseline = 'middle'
    const narrow = Math.hypot(this.F.x, this.F.y) < 300
    // Frequency along the front edge.
    ctx.textAlign = 'center'
    const ticks = (narrow ? [20, 100, 1000, 10000] : FREQ_TICKS).filter((hz) => hz <= topHz * 1.001)
    for (const hz of ticks) {
      const q = this.p(freqToPosition(hz, SPECTRUM_MIN_HZ, topHz), 0, 0)
      this.segment(ctx, q, { x: q.x, y: q.y + 4 }, '#9fb4ff80')
      ctx.fillText(hz < 1000 ? `${hz}` : `${hz / 1000}k`, q.x, q.y + 13)
    }
    const mid = this.p(0.5, 0, 0)
    ctx.font = '600 11px system-ui, sans-serif'
    ctx.fillStyle = '#7dd3fc'
    ctx.fillText(narrow ? 'FREQUENCY (Hz)' : 'FREQUENCY (Hz), low to high', mid.x, mid.y + 31 + Math.abs(this.F.y) / 2)
    // Time along the right edge: now at the front, older towards the back.
    ctx.font = '11px system-ui, sans-serif'
    ctx.fillStyle = '#ced9ef'
    ctx.textAlign = 'left'
    const edge = Math.hypot(this.A.x, this.A.y)
    const every = edge / input.seconds < 24 ? 2 : 1
    const across = Math.hypot(this.F.x, this.F.y) || 1
    const ox = (this.F.x / across) * 8
    const oy = (this.F.y / across) * 8
    for (let s = 0; s <= input.seconds; s += every) {
      const q = this.p(1, s / input.seconds, 0)
      this.segment(ctx, q, { x: q.x + ox / 2, y: q.y + oy / 2 }, '#f9a8d480')
      ctx.fillText(s === 0 ? 'now' : `−${s} s`, q.x + ox + 3, q.y + oy - (s === 0 ? 4 : 0))
    }
    if (edge > 60) {
      const a = this.p(1, 0, 0)
      const b = this.p(1, 1, 0)
      const angle = Math.atan2(b.y - a.y, b.x - a.x)
      const m = this.p(1, 0.5, 0)
      // Outwards from the floor, past the tick labels.
      const out = Math.hypot(this.F.x, this.F.y) || 1
      ctx.save()
      ctx.translate(m.x + (this.F.x / out) * 46, m.y + (this.F.y / out) * 46)
      ctx.rotate(angle > Math.PI / 2 || angle < -Math.PI / 2 ? angle + Math.PI : angle)
      ctx.textAlign = 'center'
      ctx.font = '600 11px system-ui, sans-serif'
      ctx.fillStyle = '#f9a8d4'
      ctx.fillText(narrow ? 'TIME' : 'TIME, older towards the back', 0, 0)
      ctx.restore()
    }
    // Level up the front-left edge, when the view is not from straight above.
    const rise = Math.hypot(this.T.x, this.T.y)
    if (rise > 24) {
      ctx.textAlign = 'right'
      ctx.font = '11px system-ui, sans-serif'
      ctx.fillStyle = '#ced9ef'
      this.segment(ctx, this.p(0, 0, 0), this.p(0, 0, 1), '#9fb4ff60')
      for (const db of rise > 90 ? [0, -30, -60, -90, -120] : [0, -60, -120]) {
        const q = this.p(0, 0, levelHeight(db))
        this.segment(ctx, q, { x: q.x - 4, y: q.y }, '#9fb4ff80')
        ctx.fillText(String(db), q.x - 7, q.y)
      }
      const top = this.p(0, 0, 1)
      ctx.fillStyle = '#7dd3fc'
      ctx.font = '600 11px system-ui, sans-serif'
      ctx.fillText('dBFS', top.x + 12, top.y - 12)
    }
  }

  private measure(input: WaterfallInput, level: number): void {
    const { plan } = input
    const cols = this.cols
    const ic = Math.min(cols - 1, Math.max(0, Math.floor(freqToPosition(input.inspectHz, SPECTRUM_MIN_HZ, input.selected.topHz) * cols)))
    const hasFront = this.ok[0] === 1 && plan.kind !== 'parts'
    const frontDb = hasFront ? this.value(0, 0, ic) : null
    const frontShare: Record<string, number> = {}
    let inspectOwner: string | null = null
    if (hasFront && plan.kind === 'loudest') {
      if (frontDb !== null && frontDb >= QUIET_DB) inspectOwner = plan.parts[this.owners[ic]].id
      let audible = 0
      for (let c = 0; c < cols; c++) {
        if (this.value(0, 0, c) < QUIET_DB) continue
        audible++
        const id = plan.parts[this.owners[c]].id
        frontShare[id] = (frontShare[id] ?? 0) + 1
      }
      for (const id of Object.keys(frontShare)) frontShare[id] = Math.round((frontShare[id] / audible) * 1000) / 1000
    }
    let rows = 0
    let oldest: number | null = null
    for (let r = 0; r < this.rowCount; r++) {
      if (!this.ok[r]) continue
      rows++
      oldest = Math.round(r * this.step * SLICE_SECONDS * 1000) / 1000
    }
    const a = this.p(0, 0, 0)
    const b = this.p(1, 0, 0)
    this.stats = {
      style: input.style,
      level,
      columns: cols,
      rows,
      step: this.step,
      oldest,
      frontDb: frontDb === null ? null : Math.round(frontDb * 100) / 100,
      inspectOwner,
      frontShare,
      front: [a.x, a.y, b.x, b.y].map((v) => Math.round(v)) as [number, number, number, number],
    }
  }

  /** Frequency position 0..1 under the pointer: on the front face, or on the floor. */
  inspect(x: number, y: number): number | null {
    const { o, F, A, T } = this
    const solve = (U: Point, V: Point) => {
      const det = U.x * V.y - U.y * V.x
      if (Math.abs(det) < 1e-6) return null
      const dx = x - o.x
      const dy = y - o.y
      return [(dx * V.y - dy * V.x) / det, (U.x * dy - U.y * dx) / det]
    }
    const face = solve(F, T)
    if (face && face[0] >= 0 && face[0] <= 1 && face[1] >= -0.05 && face[1] <= 1.05) return face[0]
    const floor = solve(F, A)
    if (floor && floor[0] >= 0 && floor[0] <= 1 && floor[1] >= 0 && floor[1] <= 1) return floor[0]
    return null
  }
}
