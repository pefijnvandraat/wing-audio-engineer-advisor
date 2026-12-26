import { useEffect, useId, useMemo, useRef, useState, type PointerEvent } from 'react'
import { audioEngine } from '../app/controller'
import { registerProbe } from '../app/diagnostics'
import {
  type FftSpectrum,
  OCTAVE_BANDS_HZ,
  SPECTRUM_FLOOR_DB,
  SPECTRUM_MIN_HZ,
  formatFrequency,
  formatLevel,
  freqToPosition,
  positionToFreq,
  spectrumTopHz,
  type SpectrumChannels,
} from '../audio/analysis/spectrum'
import {
  HISTORY_COLUMNS,
  HISTORY_DEFAULT_SECONDS,
  HISTORY_MAX_SECONDS,
  HISTORY_MIN_SECONDS,
  SLICE_SECONDS,
  SpectrumHistory,
  waterfallPlan,
  type WaterfallColour,
} from '../audio/analysis/spectrumHistory'
import { spectrumGroup, SpectrumSignal } from '../audio/analysis/spectrumSignal'
import { paletteFor } from '../instruments/palettes'
import { driveAnalysis } from '../scenes/analysisDriver'
import { HEAT_GRADIENT, HIDDEN_GREY, QUIET_DB, SpectrumScene, type WaterfallLayer, type WaterfallStyle } from '../scenes/spectrumScene'
import { useLiveStore } from '../state/liveStore'
import { usePlayerStore } from '../state/playerStore'
import { useSettingsStore } from '../state/settingsStore'
import { useStemsStore } from '../state/stemsStore'
import { useUiStore } from '../state/uiStore'
import { ChevronIcon } from './icons'
import { readDemoSpectrum } from '../wing/spectrum'

const TOP_DB = 0
const BOTTOM_DB = -120
const DB_GRID = [0, -20, -40, -60, -80, -100, -120]
const FREQ_GRID = [20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000]
const SLIDER_STEPS = 1000
const READOUT_MS = 250
const COLORS = { combined: '#67e8f9', left: '#38bdf8', right: '#f472b6', hold: 'rgba(255,255,255,0.55)', grid: 'rgba(255,255,255,0.09)' }

let savedSpectrumView: SpectrumScene['viewState'] | null = null

interface Readout {
  peak: { hz: number; db: number } | null
  inspectHz: number
  inspectDb: number
  inspectLeft: number | null
  inspectRight: number | null
  total: number
  bands: number[]
  /** Part that is loudest at the inspected frequency, when the source has separate parts. */
  /** Id of the loudest part at the inspected frequency. */
  owner: string | null
  /** Id of the loudest part in each octave band. */
  bandOwners: (string | null)[]
  /** Live AI: seconds the parts (and the time axis) run behind the input. */
  delay: number | null
  running: boolean
}

function shortHz(hz: number): string {
  return hz >= 1000 ? `${hz / 1000}k` : `${hz}`
}

function bandName(hz: number): string {
  return hz >= 1000 ? `${hz / 1000} kHz` : `${hz} Hz`
}

function drawFlat(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  spectrum: FftSpectrum | null,
  cols: { combined: Float32Array; left: Float32Array; right: Float32Array; hold: Float32Array },
  options: { channels: SpectrumChannels; hold: boolean; inspectHz: number },
  topHz: number,
): void {
  const x0 = 40
  const x1 = width - 10
  const y0 = 10
  const y1 = height - 22
  const w = Math.max(1, Math.min(cols.combined.length, Math.floor(x1 - x0)))
  ctx.fillStyle = '#070512'
  ctx.fillRect(0, 0, width, height)
  ctx.font = '10px system-ui, sans-serif'
  ctx.lineWidth = 1
  const yOf = (db: number) => y0 + ((TOP_DB - Math.min(TOP_DB, Math.max(BOTTOM_DB, db))) / (TOP_DB - BOTTOM_DB)) * (y1 - y0)
  const xOf = (hz: number) => x0 + freqToPosition(hz, SPECTRUM_MIN_HZ, topHz) * (x1 - x0)
  ctx.strokeStyle = COLORS.grid
  ctx.fillStyle = 'rgba(255,255,255,0.6)'
  ctx.textAlign = 'right'
  ctx.textBaseline = 'middle'
  for (const db of DB_GRID) {
    const y = Math.round(yOf(db)) + 0.5
    ctx.beginPath()
    ctx.moveTo(x0, y)
    ctx.lineTo(x1, y)
    ctx.stroke()
    ctx.fillText(`${db}`, x0 - 6, y)
  }
  ctx.textAlign = 'center'
  ctx.textBaseline = 'top'
  for (const hz of FREQ_GRID) {
    if (hz > topHz) continue
    const x = Math.round(xOf(hz)) + 0.5
    ctx.beginPath()
    ctx.moveTo(x, y0)
    ctx.lineTo(x, y1)
    ctx.stroke()
    ctx.fillText(shortHz(hz), x, y1 + 6)
  }
  if (!spectrum) return
  const line = (values: Float32Array, color: string, lineWidth: number, fill: boolean) => {
    ctx.beginPath()
    for (let x = 0; x < w; x++) {
      const y = yOf(values[x])
      if (x === 0) ctx.moveTo(x0 + x, y)
      else ctx.lineTo(x0 + x, y)
    }
    if (fill) {
      ctx.lineTo(x0 + w, y1)
      ctx.lineTo(x0, y1)
      ctx.closePath()
      const gradient = ctx.createLinearGradient(0, y0, 0, y1)
      gradient.addColorStop(0, 'rgba(103,232,249,0.45)')
      gradient.addColorStop(1, 'rgba(129,140,248,0.05)')
      ctx.fillStyle = gradient
      ctx.fill()
    }
    ctx.strokeStyle = color
    ctx.lineWidth = lineWidth
    ctx.stroke()
  }
  if (options.channels === 'split' && spectrum.rightDb) {
    line(spectrum.columns(spectrum.leftDb, w, cols.left, SPECTRUM_MIN_HZ, topHz), COLORS.left, 1.5, false)
    line(spectrum.columns(spectrum.rightDb, w, cols.right, SPECTRUM_MIN_HZ, topHz), COLORS.right, 1.5, false)
  } else {
    line(spectrum.columns(spectrum.db, w, cols.combined, SPECTRUM_MIN_HZ, topHz), COLORS.combined, 1.5, true)
  }
  if (options.hold) line(spectrum.columns(spectrum.holdDb, w, cols.hold, SPECTRUM_MIN_HZ, topHz), COLORS.hold, 1, false)
  const ix = xOf(options.inspectHz)
  ctx.strokeStyle = 'rgba(253,224,71,0.8)'
  ctx.setLineDash([3, 3])
  ctx.beginPath()
  ctx.moveTo(ix, y0)
  ctx.lineTo(ix, y1)
  ctx.stroke()
  ctx.setLineDash([])
  ctx.fillStyle = 'rgb(253,224,71)'
  ctx.beginPath()
  ctx.arc(ix, yOf(spectrum.levelAt(options.inspectHz)), 3, 0, Math.PI * 2)
  ctx.fill()
}

const STYLES: { id: WaterfallStyle; label: string }[] = [
  { id: 'lines', label: 'Lines' },
  { id: 'mountain', label: 'Mountain landscape' },
  { id: 'sonogram', label: 'Sonogram (top view)' },
]

const COLOURS: { id: WaterfallColour; label: string }[] = [
  { id: 'loudest', label: 'Loudest part' },
  { id: 'parts', label: 'Each part, see-through' },
  { id: 'level', label: 'Level (heat map)' },
]

/** A part's name; hidden parts are grey in the picture, so the name says so. */
function partName(layer: WaterfallLayer): string {
  return layer.visible ? layer.label : `${layer.label} (hidden)`
}

/** Id of the part with the highest level, or null when every part is silent. */
function loudest<T extends { id: string }>(items: T[], level: (item: T) => number): string | null {
  let best: T | null = null
  let max = SPECTRUM_FLOOR_DB + 0.5
  for (const item of items) {
    const db = level(item)
    if (db > max) {
      max = db
      best = item
    }
  }
  return best?.id ?? null
}

export function SpectrumView() {
  const stems = useStemsStore((s) => s.stems)
  const track = usePlayerStore((s) => s.track)
  const status = usePlayerStore((s) => s.status)
  const assignments = useLiveStore((s) => s.appliedAssignments)
  const theme = useSettingsStore((s) => s.theme)
  const glow = useSettingsStore((s) => s.bloomIntensity)
  const reset = useUiStore((s) => s.cameraResetToken)
  const focus = useUiStore((s) => s.focusToken)
  const controlsHidden = useUiStore((s) => s.controlsHidden)
  const detailsOpen = useUiStore((s) => s.spectrumDetailsOpen)
  const setDetailsOpen = useUiStore((s) => s.setSpectrumDetailsOpen)
  const [flat, setFlat] = useState(false)
  const [style, setStyle] = useState<WaterfallStyle>('lines')
  const [colour, setColour] = useState<WaterfallColour>('loudest')
  const [seconds, setSeconds] = useState(HISTORY_DEFAULT_SECONDS)
  const scene = useRef<SpectrumScene | null>(null)
  // Only a new track/rig or a Studio remap replaces taps. Preserve paused frames on mute and solo.
  const signals = useMemo(() => track
    ? audioEngine.spectrumSources().map((s) => new SpectrumSignal(s, audioEngine.context.sampleRate))
    : [], [track, assignments])
  const history = useMemo(() => new SpectrumHistory(signals.length), [signals])
  const [sourceId, setSourceId] = useState('')
  const { mix, selected, parts } = spectrumGroup(signals, sourceId)
  const source = selected?.source
  const layers: WaterfallLayer[] = parts.map((signal) => {
    const stem = stems.find((s) => s.id === signal.source.id)
    return {
      index: signals.indexOf(signal),
      id: signal.source.id,
      label: signal.source.id === 'live' ? 'Live mix' : signal.source.label,
      color: paletteFor(theme, stem?.kind ?? 'mix').primary,
      visible: stem?.visible ?? true,
    }
  })
  // Two or more genuine parts. A full mix on its own is never split into invented instruments.
  const genuine = layers.length >= 2
  const combined = selected === mix
  const split = genuine && combined
  const plan = mix && selected
    ? waterfallPlan(
      colour,
      genuine ? layers : [],
      { id: selected.source.id, label: layers.find((l) => l.id === selected.source.id)?.label ?? selected.source.label },
      genuine
        ? { id: mix.source.id, label: mix.source.label, color: paletteFor(theme, 'mix').primary }
        : { id: mix.source.id, label: layers[0]?.label ?? mix.source.label, color: layers[0]?.color ?? paletteFor(theme, 'mix').primary },
    )
    : null
  const heightIndex = plan?.kind === 'loudest' || plan?.kind === 'parts' ? signals.indexOf(mix) : signals.indexOf(selected)
  const lastFocus = useRef(focus)
  useEffect(() => {
    if (focus !== lastFocus.current) setSourceId(useStemsStore.getState().selectedId ?? '')
    lastFocus.current = focus
  }, [focus])
  const stereo = (source?.tap.channels ?? 1) === 2
  const [channels, setChannels] = useState<SpectrumChannels>('combined')
  const [hold, setHold] = useState(true)
  const [inspectStep, setInspectStep] = useState(() => Math.round(freqToPosition(1000, SPECTRUM_MIN_HZ, 22000) * SLIDER_STEPS))
  const [readout, setReadout] = useState<Readout | null>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const wrapRef = useRef<HTMLDivElement>(null)
  const id = useId()
  const sampleRate = selected?.fft.sampleRate ?? 44100
  const topHz = spectrumTopHz(sampleRate)
  const inspectHz = positionToFreq(inspectStep / SLIDER_STEPS, SPECTRUM_MIN_HZ, topHz)
  const effectiveChannels: SpectrumChannels = stereo ? channels : 'combined'
  const display = { channels: effectiveChannels, hold, inspectHz, mix, selected, layers, split, plan, heightIndex, style, colour, seconds, glow }
  const options = useRef(display)
  options.current = display
  const live = useRef({ frames: 0, drawMs: 0, sceneMs: 0 })

  useEffect(() => {
    scene.current?.resetView()
  }, [reset])

  useEffect(() => {
    const canvas = canvasRef.current
    const wrap = wrapRef.current
    const ctx = canvas?.getContext('2d', { alpha: false }) ?? null
    if (!canvas || !wrap || !ctx) return
    const chart = flat ? null : new SpectrumScene(canvas, options.current.style)
    if (chart && savedSpectrumView) chart.restoreView(savedSpectrumView)
    scene.current = chart
    const size = { width: 0, height: 0, dpr: 1 }
    const resize = () => {
      const rect = wrap.getBoundingClientRect()
      size.dpr = Math.min(window.devicePixelRatio || 1, 2)
      size.width = Math.max(1, Math.floor(rect.width))
      size.height = Math.max(1, Math.floor(rect.height))
      canvas.width = Math.round(size.width * size.dpr)
      canvas.height = Math.round(size.height * size.dpr)
    }
    resize()
    const observer = new ResizeObserver(resize)
    observer.observe(wrap)
    const cols = { combined: new Float32Array(4096), left: new Float32Array(4096), right: new Float32Array(4096), hold: new Float32Array(4096) }
    const bands = new Float32Array(OCTAVE_BANDS_HZ.length)
    const partBands = signals.map(() => new Float32Array(OCTAVE_BANDS_HZ.length))
    const write = (i: number, out: Float32Array) => {
      const fft = signals[i].fft
      fft.columns(fft.db, HISTORY_COLUMNS, out, SPECTRUM_MIN_HZ, fft.topHz)
    }
    const state = live.current
    state.frames = 0
    state.drawMs = 0
    state.sceneMs = 0
    let last = performance.now()
    let lastReadout = 0
    let lastSignal: SpectrumSignal | undefined
    let lastKey = ''
    let fpsStart = last
    let fpsFrames = 0
    let raf = 0
    const frame = (now: number) => {
      const frameMs = now - last
      const dt = Math.min(Math.max(frameMs / 1000, 0), 0.5)
      last = now
      driveAnalysis(dt)
      const engineState = audioEngine.getState()
      const running = engineState === 'playing' || engineState === 'live'
      if (!running && signals.length && usePlayerStore.getState().track) {
        for (const signal of signals) signal.update(dt)
        history.clear()
        setReadout(null)
        usePlayerStore.getState().setTrack(null, 0)
        usePlayerStore.getState().setStatus('empty')
      }
      const t0 = performance.now()
      const o = options.current
      const spectrum = o.selected?.fft ?? null
      const demoFrames = running ? readDemoSpectrum()?.frames : undefined
      if (demoFrames) {
        for (const sample of demoFrames) {
          if (history.newest !== null && Math.floor(sample.capturedAt / 50) <= history.newest) continue
          for (const signal of signals) signal.update(SLICE_SECONDS, sample)
          history.advance(sample.capturedAt / 1000, true, audioEngine.seekCount, write)
        }
      } else {
        if (running) for (const signal of signals) signal.update(dt)
        // Live history contains only measured slices, never repeated gap fillers.
        history.advance(audioEngine.getCurrentTime(), running, audioEngine.seekCount, write)
      }
      // While paused or stopped the picture only changes with the view, the options or the size.
      if (chart) chart.controls.rotateSpeed = 0.55 * Math.max(0.1, useSettingsStore.getState().cameraSpeed)
      const pose = chart?.pose
      const key = running
        ? ''
        : [
          size.width, size.height, size.dpr, history.newest, history.clears, o.style, o.colour, o.seconds, o.channels, o.hold,
          o.inspectHz, o.glow, o.heightIndex, o.selected?.source.id, o.plan?.kind, o.plan?.kind === 'single' ? o.plan.color : '',
          o.layers.map((l) => `${l.color}${l.visible ? 1 : 0}`).join(), pose?.azimuth, pose?.polar, pose?.zoom,
        ].join('|')
      const changed = running || key !== lastKey
      lastKey = key
      if (changed) {
        const t1 = performance.now()
        ctx.setTransform(size.dpr, 0, 0, size.dpr, 0, 0)
        if (chart && o.selected && o.plan) {
          chart.draw(ctx, size.width, size.height, {
            history,
            plan: o.plan,
            heightIndex: o.heightIndex,
            selected: o.selected.fft,
            style: o.style,
            seconds: o.seconds,
            channels: o.channels,
            hold: o.hold,
            inspectHz: o.inspectHz,
            glow: o.glow,
          })
        } else {
          drawFlat(ctx, size.width, size.height, spectrum, cols, o, spectrum?.topHz ?? 22000)
        }
        const t2 = performance.now()
        state.drawMs = state.drawMs * 0.9 + (t2 - t0) * 0.1
        state.sceneMs = state.sceneMs * 0.9 + (t2 - t1) * 0.1
        chart?.adapt(state.sceneMs, frameMs)
        state.frames++
      }
      fpsFrames++
      if (now - fpsStart >= 1000) {
        useUiStore.getState().setFps(1000 * fpsFrames / (now - fpsStart))
        fpsStart = now
        fpsFrames = 0
      }
      if (spectrum && (lastSignal !== o.selected || now - lastReadout > READOUT_MS)) {
        lastSignal = o.selected
        lastReadout = now
        spectrum.bandLevels(OCTAVE_BANDS_HZ, bands)
        const owners = o.split ? o.layers : []
        for (const l of owners) signals[l.index].fft.bandLevels(OCTAVE_BANDS_HZ, partBands[l.index])
        const liveInput = engineState === 'live' ? audioEngine.debugInfo().liveInput : null
        const inspectDb = spectrum.levelAt(o.inspectHz)
        setReadout({
          peak: o.selected.peak,
          inspectHz: o.inspectHz,
          inspectDb,
          inspectLeft: spectrum.rightDb ? spectrum.levelAt(o.inspectHz, 'left') : null,
          inspectRight: spectrum.rightDb ? spectrum.levelAt(o.inspectHz, 'right') : null,
          total: spectrum.totalLevel(),
          bands: Array.from(bands),
          // As in the picture: where the full mix is too quiet (for example parts that cancel), no part leads.
          owner: o.split && inspectDb >= QUIET_DB ? loudest(owners, (l) => signals[l.index].fft.levelAt(o.inspectHz)) : null,
          bandOwners: o.split ? OCTAVE_BANDS_HZ.map((_, b) => (bands[b] >= QUIET_DB ? loudest(owners, (l) => partBands[l.index][b]) : null)) : [],
          delay: liveInput?.mode === 'ai' && typeof liveInput.delaySeconds === 'number' ? liveInput.delaySeconds : null,
          running,
        })
      }
      raf = requestAnimationFrame(frame)
    }
    raf = requestAnimationFrame(frame)
    return () => {
      cancelAnimationFrame(raf)
      observer.disconnect()
      if (chart) savedSpectrumView = chart.viewState
      chart?.controls.dispose()
      scene.current = null
      setReadout(null)
    }
  }, [signals, history, flat])

  useEffect(
    () =>
      registerProbe('spectrum', () => {
        const s = live.current
        const o = options.current
        const { selected, mix, layers } = o
        const sp = selected?.fft
        const round = (v: number) => Math.round(v * 100) / 100
        const newest = history.newest
        return {
          sourceId: selected?.source.id ?? null,
          sources: signals.map(({ source: x }) => ({ id: x.id, label: x.label, channels: x.tap.channels })),
          mixId: mix?.source.id ?? null,
          layers: layers.map(({ id, label, color, visible, index }) => ({
            id, label, color, visible, peak: signals[index].peak, total: round(signals[index].fft.totalLevel()),
          })),
          camera: scene.current?.pose ?? null,
          history: {
            slices: history.size,
            sliceSeconds: SLICE_SECONDS,
            newest: newest === null ? null : round(newest * SLICE_SECONDS),
            clears: history.clears,
          },
          waterfall: scene.current?.stats
            ? { ...scene.current.stats, plan: o.plan?.kind ?? null, colour: o.colour, seconds: o.seconds }
            : null,
          channels: o.channels,
          frames: s.frames,
          drawMs: round(s.drawMs),
          sceneMs: round(s.sceneMs),
          sampleRate: sp?.sampleRate ?? null,
          topHz: sp?.topHz ?? null,
          binHz: sp ? round(sp.binHz) : null,
          peak: sp?.peak() ?? null,
          total: sp ? round(sp.totalLevel()) : null,
          left: sp ? round(sp.levelAt(o.inspectHz, 'left')) : null,
          right: sp?.rightDb ? round(sp.levelAt(o.inspectHz, 'right')) : null,
          inspectHz: round(o.inspectHz),
          inspectDb: sp ? round(sp.levelAt(o.inspectHz)) : null,
          bands: sp ? Array.from(sp.bandLevels(), round) : [],
        }
      }),
    [signals, history],
  )

  const silent = !readout || readout.total <= SPECTRUM_FLOOR_DB + 0.5
  const peakText = readout?.peak && !silent ? `${formatFrequency(readout.peak.hz)} at ${formatLevel(readout.peak.db)}` : 'no signal'
  const paused = track !== null && status !== 'playing' && status !== 'live'
  const styleLabel = STYLES.find((s) => s.id === style)?.label ?? style
  const shown = layers.filter((l) => l.visible).map((l) => l.label).join(', ') || 'all hidden'
  const colourText = !plan
    ? ''
    : plan.kind === 'loudest'
      ? `Colour shows the loudest part at each frequency and moment: ${shown}`
      : plan.kind === 'parts'
        ? `One see-through waterfall per part: ${shown}`
        : plan.kind === 'single'
          ? genuine
            ? `${plan.label} alone`
            : `${plan.label} only. This source has no separate parts`
          : `Colour shows the level of ${plan.label}, from dark (quiet) to bright (loud)`
  const ownerLayer = layers.find((l) => l.id === readout?.owner)
  const ownerName = ownerLayer ? partName(ownerLayer) : null
  const ownerText = ownerName ? `Loudest part at ${formatFrequency(readout!.inspectHz)}: ${ownerName}. ` : ''
  const description = source
    ? `${flat ? '' : `Waterfall, ${styleLabel}, last ${seconds} seconds, newest at the front. ${colourText}. `}Frequency spectrum of ${source.label}. Loudest: ${peakText}. ${ownerText}Total level: ${readout ? formatLevel(readout.total) : 'not measured yet'}.`
    : 'Frequency spectrum. Nothing is loaded.'
  const timeNote = 'Time: newest at the front. Each slice is a received input window; gaps contain no measurements.'

  const onPointer = (e: PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect()
    if (e.type === 'pointermove' && e.buttons) return
    const pos = flat ? (e.clientX - rect.left - 40) / Math.max(1, rect.width - 50)
      : scene.current?.inspect(e.clientX - rect.left, e.clientY - rect.top)
    if (pos == null || pos < 0 || pos > 1) return
    setInspectStep(Math.round(pos * SLIDER_STEPS))
  }

  return (
    <section
      aria-labelledby={`${id}-title`}
      className={`pointer-events-auto flex h-full min-h-0 w-full min-w-0 flex-col [&>*]:shrink-0 ${
        controlsHidden ? 'overflow-hidden bg-[#05030f]' : 'glass gap-2 overflow-y-auto rounded-2xl p-3'
      }`}
      data-testid="spectrum-view"
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 md:max-xl:pr-9" hidden={controlsHidden}>
        <h2 id={`${id}-title`} className="text-sm font-semibold">Spectrum</h2>
        <div className="flex gap-1 rounded-lg bg-white/5 p-0.5" role="group" aria-label="Spectrum display">
          {['3D', 'Flat'].map((label, i) => (
            <button key={label} type="button" aria-pressed={flat === (i === 1)} onClick={() => setFlat(i === 1)}
              className="rounded-md px-3 py-1 text-xs text-white/70 aria-pressed:bg-sky-400/20 aria-pressed:text-sky-100">
              {label}
            </button>
          ))}
        </div>
        {source && (
          <label className="flex min-w-0 items-center gap-2 text-xs text-white/75">
            Signal
            <select
              className="min-w-0 rounded-md border border-white/15 bg-black/40 px-2 py-1 text-xs text-white"
              aria-describedby={`${id}-signal-note`}
              value={source.id}
              onChange={(e) => setSourceId(e.target.value)}
              data-testid="spectrum-source"
            >
              {signals.map(({ source: s }) => (
                <option key={s.id} value={s.id}>
                  {s.label}
                </option>
              ))}
            </select>
          </label>
        )}
        {!flat && source && (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-white/75 max-md:contents" data-testid="spectrum-waterfall-controls">
          <label className="flex items-center gap-2">
            Style
            <select
              className="rounded-md border border-white/15 bg-black/40 px-2 py-1 text-xs text-white"
              value={style}
              onChange={(e) => setStyle(e.target.value as WaterfallStyle)}
              data-testid="spectrum-style"
            >
              {STYLES.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
            </select>
          </label>
          <label className="flex items-center gap-2">
            Colour
            <select
              className="rounded-md border border-white/15 bg-black/40 px-2 py-1 text-xs text-white"
              value={colour}
              aria-describedby={`${id}-colour-note`}
              onChange={(e) => setColour(e.target.value as WaterfallColour)}
              data-testid="spectrum-colour"
            >
              {COLOURS.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
            </select>
          </label>
          <label className="flex min-w-[10rem] items-center gap-2">
            <span className="whitespace-nowrap">History</span>
            <input
              id={`${id}-history`}
              type="range"
              className="w-24 min-w-0 flex-1"
              min={HISTORY_MIN_SECONDS}
              max={HISTORY_MAX_SECONDS}
              step={1}
              value={seconds}
              aria-valuetext={`${seconds} seconds`}
              onChange={(e) => setSeconds(Number(e.target.value))}
              data-testid="spectrum-history"
            />
            <output htmlFor={`${id}-history`} className="w-8 tabular-nums text-white/85">{seconds} s</output>
          </label>
          </div>
        )}
        {!flat && <button type="button" className="btn ml-auto px-2 py-1 text-xs" onClick={() => scene.current?.resetView()}>Reset view</button>}
      </div>

      <div ref={wrapRef} className="relative min-h-[245px] flex-1">
        <canvas
          ref={canvasRef}
          className={`absolute inset-0 h-full w-full ${controlsHidden ? '' : 'rounded-xl'} ${flat ? 'cursor-crosshair' : 'cursor-grab active:cursor-grabbing'}`}
          role="img"
          aria-label={description}
          aria-describedby={flat ? undefined : `${id}-camera`}
          tabIndex={flat ? undefined : 0}
          onKeyDown={(e) => {
            const controls = scene.current?.controls
            if (!controls || e.ctrlKey || e.metaKey || e.altKey) return
            switch (e.key) {
              case 'ArrowLeft': controls.rotateLeft(0.1); break
              case 'ArrowRight': controls.rotateLeft(-0.1); break
              case 'ArrowDown': controls.rotateUp(-0.1); break
              case 'ArrowUp': controls.rotateUp(0.1); break
              case '+':
              case '=': controls.dollyIn(0.9); break
              case '-': controls.dollyOut(0.9); break
              case 'Home': scene.current?.resetView(); break
              default: return
            }
            if (e.key !== 'Home') scene.current?.markInteraction()
            e.preventDefault()
            e.stopPropagation()
          }}
          onPointerMove={onPointer}
          onPointerDown={onPointer}
          data-testid="spectrum-canvas"
        />
        {!source && (
          <p className="absolute inset-0 flex items-center justify-center p-4 text-center text-sm text-white/70">
            No fresh spectrum is available for the selected input.
          </p>
        )}
        {source && (
          <p className={`pointer-events-none absolute text-[11px] text-white/60 ${flat ? `right-3 ${controlsHidden ? 'top-14' : 'top-2'}` : 'left-3 top-2'}`} aria-hidden="true">
            {flat ? 'dBFS / Hz' : 'Drag to rotate · Scroll to zoom'}
          </p>
        )}
        {!flat && <span id={`${id}-camera`} className="sr-only">Arrow keys rotate. Plus and minus zoom. Home resets the view.</span>}
      </div>

      {source && (
        <details
          className="group"
          open={detailsOpen}
          onToggle={(e) => setDetailsOpen(e.currentTarget.open)}
          hidden={controlsHidden}
          data-testid="spectrum-details"
        >
          <summary
            className="flex min-h-6 w-fit cursor-pointer list-none items-center gap-1.5 rounded-md pr-2 text-xs text-white/75 hover:text-white [&::-webkit-details-marker]:hidden"
            data-testid="spectrum-details-toggle"
          >
            <ChevronIcon className="transition-transform group-open:rotate-90" />
            {flat ? 'Readings and octave table' : 'Legend, readings and octave table'}
          </summary>
          <div className="mt-1 flex flex-col gap-2">
            {!flat && (
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <div role="group" aria-label="Show one part" className="flex max-h-20 flex-wrap gap-1 overflow-y-auto" data-testid="spectrum-layers">
                  {layers.map((layer) => (
                    <button
                      type="button"
                      key={layer.id}
                      aria-pressed={selected.source.id === layer.id}
                      disabled={!genuine}
                      className="flex max-w-full items-center gap-1.5 rounded-full border border-white/10 bg-white/[.03] px-2 py-1 text-xs hover:bg-white/10 aria-pressed:border-white/60"
                      onClick={() => setSourceId(selected.source.id === layer.id ? '' : layer.id)}
                    >
                      <span className="h-3 w-3 shrink-0 rounded-full" style={{ background: layer.color }} aria-hidden="true" />
                      <span className="truncate">{layer.label}</span>
                      {!layer.visible && <span className="text-white/65">hidden</span>}
                    </button>
                  ))}
                </div>
                {plan?.kind === 'level' && (
                  <div className="flex items-center gap-1.5 text-[11px] text-white/65" aria-hidden="true" data-testid="spectrum-heat-scale">
                    <span>−120</span>
                    <span className="h-2.5 w-28 rounded-full" style={{ background: HEAT_GRADIENT }} />
                    <span>0 dBFS</span>
                  </div>
                )}
              </div>
            )}
            {!flat && plan && (
              <p id={`${id}-colour-note`} className="text-[11px] text-white/65" data-testid="spectrum-colour-note">
                {plan.kind === 'loudest' && 'Colour: the part that is loudest at that frequency and moment, brighter when louder. Grey: too quiet to tell, or a hidden part.'}
                {plan.kind === 'parts' && 'Each part has its own see-through waterfall in its own colour.'}
                {plan.kind === 'single' && genuine && `${plan.label} alone, in its own colour. Select it again to see all parts.`}
                {plan.kind === 'single' && !genuine && `${plan.label}: this source has no separate parts, so it has one colour. No instruments are invented. Choose Level for a heat map.`}
                {plan.kind === 'level' && `Colour: level of ${plan.label}, from dark (−120 dBFS) to bright (0 dBFS).`}
              </p>
            )}
            <p id={`${id}-signal-note`} className="text-[11px] text-white/65">
              {source.note}. {!flat && timeNote}
              {paused && !flat && ' Paused: the waterfall stands still.'}
            </p>
            <div className="flex flex-wrap items-end gap-x-4 gap-y-2 text-xs">
              <fieldset className="flex items-center gap-3" disabled={!stereo}>
                <legend className="float-left mr-1 text-white/60">Channels{stereo ? '' : ' (mono signal)'}</legend>
                <label className="flex items-center gap-1">
                  <input type="radio" name={`${id}-channels`} checked={effectiveChannels === 'combined'} onChange={() => setChannels('combined')} />
                  Combined
                </label>
                <label className="flex items-center gap-1">
                  <input type="radio" name={`${id}-channels`} checked={effectiveChannels === 'split'} onChange={() => setChannels('split')} />
                  <span><span className="text-sky-300">Left</span> and <span className="text-pink-300">right</span></span>
                </label>
              </fieldset>
              <label className="flex items-center gap-1">
                <input type="checkbox" checked={hold} onChange={(e) => setHold(e.target.checked)} />
                Peak hold
              </label>
              <label className="flex min-w-[12rem] flex-1 items-center gap-2">
                <span className="whitespace-nowrap">Inspect frequency</span>
                <input
                  id={`${id}-inspect`}
                  type="range"
                  className="min-w-0 flex-1"
                  min={0}
                  max={SLIDER_STEPS}
                  step={1}
                  value={inspectStep}
                  aria-valuetext={formatFrequency(inspectHz)}
                  onChange={(e) => setInspectStep(Number(e.target.value))}
                  data-testid="spectrum-inspect"
                />
              </label>
            </div>
            <output htmlFor={`${id}-inspect`} aria-live="off" className="block text-xs text-white/85" data-testid="spectrum-readout">
              <span className="text-amber-200">{formatFrequency(readout?.inspectHz ?? inspectHz)}</span>:{' '}
              {readout ? formatLevel(readout.inspectDb) : 'not measured yet'}
              {readout && readout.inspectLeft !== null && readout.inspectRight !== null && (
                <span className="text-white/60">
                  {' '}
                  (left {formatLevel(readout.inspectLeft)}, right {formatLevel(readout.inspectRight)})
                </span>
              )}
              {split && <span className="text-white/60"> · Loudest part here: {ownerName ?? 'none'}</span>}
              <span className="text-white/60"> · Loudest: {peakText}</span>
              <span className="text-white/60"> · Total: {readout ? formatLevel(readout.total) : 'not measured yet'}</span>
              {paused && <span className="text-white/60"> · Paused: showing the last measurement</span>}
            </output>
            <div className="overflow-x-auto border-t border-white/10 pt-1">
              <table className="w-full min-w-[28rem] text-center text-[11px] tabular-nums" data-testid="spectrum-bands">
                <caption className="pb-1 text-left text-white/60">
                  Octave bands of {source.label}, dBFS (total power in each band)
                </caption>
                <thead>
                  <tr>
                    <th scope="row" className="text-left font-normal text-white/60">
                      Band
                    </th>
                    {OCTAVE_BANDS_HZ.map((hz) => (
                      <th key={hz} scope="col" className="font-normal text-white/60">
                        {bandName(hz)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <th scope="row" className="text-left font-normal text-white/60">
                      Level
                    </th>
                    {OCTAVE_BANDS_HZ.map((hz, i) => {
                      const db = readout?.bands[i] ?? SPECTRUM_FLOOR_DB
                      return <td key={hz}>{db <= SPECTRUM_FLOOR_DB + 0.5 ? '—' : db.toFixed(1)}</td>
                    })}
                  </tr>
                  {split && (
                    <tr data-testid="spectrum-band-owners">
                      <th scope="row" className="whitespace-nowrap text-left font-normal text-white/60">
                        Loudest part
                      </th>
                      {OCTAVE_BANDS_HZ.map((hz, i) => {
                        const layer = layers.find((l) => l.id === readout?.bandOwners[i])
                        const name = layer ? partName(layer) : null
                        return (
                          <td key={hz} className="max-w-[5rem] truncate" title={name ?? undefined}>
                            {layer && <span className="mr-1 inline-block h-2 w-2 rounded-full" style={{ background: layer.visible ? layer.color : HIDDEN_GREY }} aria-hidden="true" />}
                            {name ?? '—'}
                          </td>
                        )
                      })}
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
            <p className="text-[11px] text-white/55">
              4096-point Hann-window FFT, {(sampleRate / 4096).toFixed(1)} Hz per bin, up to{' '}
              {formatFrequency(topHz)}. A full-scale sine wave reads 0 dBFS.
            </p>
          </div>
        </details>
      )}
    </section>
  )
}
