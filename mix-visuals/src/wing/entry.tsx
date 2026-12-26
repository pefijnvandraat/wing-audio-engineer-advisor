import { createRoot, type Root } from 'react-dom/client'
import { Component, useEffect, type ReactNode } from 'react'
import { invalidate } from '@react-three/fiber'
import { analysisEngine, clearFeatures, replaceStages, retainFeatures, updateDemoFeature, updateFeature } from '../app/controller'
import { buildStageBands } from '../audio/analysis/soundstage'
import { toStemKind, type AudioFeatures, type StemDescriptor, type StemKind } from '../audio/types'
import type { SoundstageFeatures } from '../audio/analysis/soundstage'
import { registerBuiltInInstruments } from '../instruments'
import { UniverseCanvas } from '../scenes/UniverseCanvas'
import { useStemsStore } from '../state/stemsStore'
import { useUiStore, type ViewMode } from '../state/uiStore'
import { labelTarget } from './labelTarget'
import { useAlerts, type VisualAlert } from './alerts'
import { useWingPreferences } from './preferences'
import { readDemoSpectrum, readSpectrum, updateDemoSpectrum, updateSpectrum, type SpectrumReading } from './spectrum'
import { SpectrumView } from '../components/SpectrumView'
import { usePlayerStore } from '../state/playerStore'
import { useStagePairs, type WingVisualPair } from './stagePairs'
import DemoWorker from './demo.worker?worker&inline'
import { readProbe } from '../app/diagnostics'
import '../index.css'

export interface WingVisualInput {
  id: string
  label: string
  kind: string
  rmsDbfs: number | null
  peakDbfs: number | null
  alert?: VisualAlert
}

export interface WingVisualFrame {
  sourceKey: string
  inputs: WingVisualInput[]
  mode: ViewMode
  reducedMotion?: boolean
  spectrum?: SpectrumReading | null
  pairs?: WingVisualPair[]
  demo?: boolean
}

let root: Root | null = null
let sourceKey = ''
let signature = ''
let spectrumSignature = ''
let lastAvailableSource = ''
let lastAvailableCount = 0
let rootElement: HTMLDivElement | null = null
let freshnessTimer: ReturnType<typeof setTimeout> | null = null
interface DemoResult {
  generation: number
  mode: ViewMode
  capturedAt: number
  features: Map<StemKind, AudioFeatures>
  stages: Map<StemKind, SoundstageFeatures> | null
  spectra: { capturedAt: number; mix: Float32Array; parts: Map<StemKind, Float32Array> }[] | null
  error?: string
}
let demoWorker: Worker | null = null
let demoPending = false
let demoFailed = false
let demoGeneration = 0
let demoMode: ViewMode | null = null
let demoRequestedAt = 0
let demoResult: DemoResult | null = null

function resetDemo(): void {
  demoGeneration++
  demoMode = null
  demoRequestedAt = 0
  demoResult = null
}

function startDemoWorker(): void {
  if (demoWorker || demoFailed) return
  demoWorker = new DemoWorker()
  demoWorker.onmessage = (event: MessageEvent<DemoResult>) => {
    demoPending = false
    const result = event.data
    if (result.generation !== demoGeneration) return
    if (result.error) {
      demoFailed = true
      window.dispatchEvent(new CustomEvent('wing-visual-error', { detail: result.error }))
      return
    }
    demoResult = result
    invalidate()
  }
  demoWorker.onerror = (event) => {
    demoPending = false
    demoFailed = true
    window.dispatchEvent(new CustomEvent('wing-visual-error', { detail: event.message || 'Synthetic demo analysis failed.' }))
  }
}
registerBuiltInInstruments()

function expireFrame(): void {
  freshnessTimer = null
  sourceKey = ''
  signature = ''
  spectrumSignature = ''
  clearFeatures()
  if (demoMode !== null || demoResult !== null) resetDemo()
  updateSpectrum(null)
  updateDemoSpectrum(null)
  useStemsStore.getState().clear()
  useAlerts.getState().replace({})
  useStagePairs.getState().replace([])
  usePlayerStore.getState().setTrack(null, 0)
  usePlayerStore.getState().setStatus('empty')
  window.dispatchEvent(new CustomEvent('wing-visual-stale'))
  invalidate()
}

class GraphicsBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  componentDidCatch() {
    window.dispatchEvent(new CustomEvent('wing-visual-unavailable'))
  }
  render() {
    if (this.state.failed) return <p role="status">3D graphics are unavailable. Measurements and input controls remain available.</p>
    return this.props.children
  }
}

function CanvasHost() {
  const mode = useUiStore((state) => state.viewMode)
  useEffect(() => () => clearFeatures(), [])
  return (
    <GraphicsBoundary>
      <div style={{ position: 'absolute', inset: 0, visibility: mode === 'spectrum' ? 'hidden' : 'visible' }}>
        <UniverseCanvas />
      </div>
      {mode === 'spectrum' && (
        <div style={{ position: 'absolute', inset: 0, overflow: 'auto', background: '#05030f' }}>
          <SpectrumView />
        </div>
      )}
    </GraphicsBoundary>
  )
}

export function mount(container: HTMLElement): void {
  if (root) throw new Error('The original renderer is already mounted.')
  container.style.position = 'relative'
  rootElement = document.createElement('div')
  Object.assign(rootElement.style, { position: 'absolute', inset: '0' })
  Object.assign(labelTarget.current.style, { position: 'absolute', inset: '0', pointerEvents: 'none', overflow: 'hidden' })
  container.append(rootElement, labelTarget.current)
  root = createRoot(rootElement)
  root.render(<CanvasHost />)
}

export function update(frame: WingVisualFrame): void {
  if (!root) throw new Error('Mount the original renderer before updating it.')
  if (freshnessTimer !== null) clearTimeout(freshnessTimer)
  freshnessTimer = setTimeout(expireFrame, 3000)
  const changedSource = frame.sourceKey !== sourceKey
  if (changedSource) {
    clearFeatures()
    updateSpectrum(null)
    updateDemoSpectrum(null)
    sourceKey = frame.sourceKey
    signature = ''
    spectrumSignature = ''
    resetDemo()
  }
  const inputs = frame.inputs.slice(0, 50)
  const simulated = frame.demo === true && frame.sourceKey === 'demo'
  if (simulated) {
    if (demoMode !== frame.mode) {
      resetDemo()
      demoMode = frame.mode
    }
    startDemoWorker()
    const now = Date.now()
    if (demoWorker && !demoFailed && !demoPending && now - demoRequestedAt >= 500) {
      demoPending = true
      demoRequestedAt = now
      demoWorker.postMessage({ generation: demoGeneration, mode: frame.mode })
    }
    if (demoResult && now >= demoResult.capturedAt && now - demoResult.capturedAt <= 2500) {
      const sample = demoResult
      if (sample.stages) {
        replaceStages(new Map(inputs.flatMap((input) => {
          const stage = sample.stages?.get(toStemKind(input.kind))
          return stage ? [[input.id, stage] as const] : []
        })))
        analysisEngine.stageLayout = buildStageBands(44100, 8192)
      } else replaceStages(new Map())
      if (sample.spectra) {
        const sources = [{ id: 'all', label: 'SIMULATED demo mix', note: 'Synthetic demo, not measured audio.', tap: { channels: 1 } }]
        for (const input of inputs) {
          if (!sample.spectra.some((spectrum) => spectrum.parts.has(toStemKind(input.kind)))) continue
          sources.push({ id: input.id, label: `${input.label} (simulated)`, note: 'Synthetic demo, not measured audio.', tap: { channels: 1 } })
        }
        const frames = sample.spectra.map((spectrum) => {
          const bins = new Map<string, Float32Array>([['all', spectrum.mix]])
          for (const input of inputs) {
            const part = spectrum.parts.get(toStemKind(input.kind))
            if (part && !bins.has(input.id)) bins.set(input.id, part)
          }
          return { capturedAt: spectrum.capturedAt, bins }
        })
        updateDemoSpectrum({ key: JSON.stringify(inputs.map(({ id, kind }) => [id, kind])), capturedAt: sample.capturedAt, sources, frames })
      } else updateDemoSpectrum(null)
    } else {
      replaceStages(new Map())
      updateDemoSpectrum(null)
    }
  } else {
    replaceStages(new Map())
    updateDemoSpectrum(null)
    if (demoMode !== null || demoResult !== null) resetDemo()
  }
  const nextSignature = JSON.stringify(inputs.map(({ id, label, kind }) => [id, label, kind]))
  if (signature !== nextSignature) {
    const descriptors: StemDescriptor[] = inputs.map(({ id, label, kind }) => ({ id, label, kind: toStemKind(kind) }))
    const selected = changedSource ? null : useStemsStore.getState().selectedId
    useStemsStore.getState().setStems(descriptors)
    if (selected && descriptors.some((descriptor) => descriptor.id === selected)) useStemsStore.getState().select(selected)
    if (frame.sourceKey !== 'unavailable') {
      if (frame.sourceKey !== lastAvailableSource || lastAvailableCount !== descriptors.length)
        useUiStore.getState().requestCameraReset()
      lastAvailableSource = frame.sourceKey
      lastAvailableCount = descriptors.length
    }
    signature = nextSignature
  }
  updateSpectrum(simulated ? null : frame.spectrum ?? null)
  const reading = readSpectrum()
  retainFeatures(new Set(inputs.map((input) => input.id)))
  for (const input of inputs) {
    updateFeature(input.id, input.rmsDbfs, input.peakDbfs, reading)
    const simulatedFeature = simulated && demoResult && Date.now() >= demoResult.capturedAt &&
      Date.now() - demoResult.capturedAt <= 2500 ? demoResult.features.get(toStemKind(input.kind)) : undefined
    if (simulatedFeature) updateDemoFeature(input.id, simulatedFeature)
  }
  useAlerts.getState().replace(Object.fromEntries(inputs.flatMap(({ id, alert }) => alert ? [[id, alert]] : [])))
  const values = inputs.map((input) => analysisEngine.getFeatures(input.id)?.activity ?? 0)
  analysisEngine.global.intensity = values.length ? values.reduce((a, b) => a + b, 0) / values.length : 0
  analysisEngine.global.quiet = 1 - analysisEngine.global.intensity
  useUiStore.getState().setViewMode(frame.mode)
  labelTarget.current.style.visibility = frame.mode === 'spectrum' ? 'hidden' : 'visible'
  useWingPreferences.getState().setReducedMotion(frame.reducedMotion === true)
  useStagePairs.getState().replace(frame.pairs ?? [])
  const demoReading = simulated && frame.mode === 'spectrum' && !!readDemoSpectrum()
  const nextSpectrum = demoReading ? `demo|${inputs.map((input) => `${input.id}:${input.kind}`).join(',')}` :
    reading ? `${frame.sourceKey}|${reading.id}|${reading.sampleRate}` : ''
  if (nextSpectrum !== spectrumSignature) {
    spectrumSignature = nextSpectrum
    usePlayerStore.getState().setTrack(demoReading ? { title: 'SIMULATED demo mix', source: 'live', detail: 'Synthetic spectra' } :
      reading ? { title: reading.label, source: 'live', detail: 'Selected input spectrum' } : null, 0)
  }
  usePlayerStore.getState().setStatus(demoReading || reading ? 'live' : 'empty')
  invalidate()
}

export function select(id: string | null): void {
  if (id !== null && !useStemsStore.getState().stems.some((stem) => stem.id === id)) return
  useStemsStore.getState().select(id)
  invalidate()
}

export function focus(): void {
  useUiStore.getState().requestFocus()
  invalidate()
}

export function fit(): void {
  useUiStore.getState().requestCameraReset()
  invalidate()
}

export function diagnostic(name: string): unknown {
  if (name === 'stageCount') return useStemsStore.getState().stems.filter((stem) => analysisEngine.getStage(stem.id)).length
  return readProbe(name)
}

export function unmount(): void {
  if (freshnessTimer !== null) clearTimeout(freshnessTimer)
  freshnessTimer = null
  root?.unmount()
  root = null
  rootElement?.remove()
  rootElement = null
  labelTarget.current.remove()
  sourceKey = ''
  signature = ''
  spectrumSignature = ''
  lastAvailableSource = ''
  lastAvailableCount = 0
  updateSpectrum(null)
  updateDemoSpectrum(null)
  usePlayerStore.getState().setTrack(null, 0)
  usePlayerStore.getState().setStatus('empty')
  clearFeatures()
  demoWorker?.terminate()
  demoWorker = null
  demoPending = false
  demoFailed = false
  resetDemo()
  useAlerts.getState().replace({})
  useStagePairs.getState().replace([])
}
