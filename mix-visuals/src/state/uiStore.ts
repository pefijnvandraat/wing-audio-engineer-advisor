import { create } from 'zustand'
import type { HealthDto } from '../api/separationApi'

export type JobPhase =
  | 'idle'
  | 'checking'
  | 'uploading'
  | 'queued'
  | 'separating'
  | 'downloading'
  | 'decoding'
  | 'generating'
  | 'ready'
  | 'error'
  | 'cancelled'

export interface JobState {
  phase: JobPhase
  /** 0..1 progress of the current phase (null when indeterminate). */
  progress: number | null
  stage: string
  fileName: string | null
  error: string | null
  trackId: string | null
  canCancel: boolean
}

export type BackendStatus = 'unknown' | 'online' | 'offline'

export interface Toast {
  id: number
  kind: 'info' | 'success' | 'error'
  message: string
}

export type QualityLevel = 'low' | 'medium' | 'high'

/** All views use the same audio mix. */
export type ViewMode = 'universe' | 'soundstage' | 'spectrum'

/** Order of the views in the switch and for the V key. */
export const VIEW_ORDER: readonly ViewMode[] = ['universe', 'soundstage', 'spectrum']
/** Camera angles of the Soundstage: listener in front, stage plot from above, or from the side. */
export type StagePerspective = 'front' | 'top' | 'side'

export interface ScreenRect {
  left: number
  top: number
  right: number
  bottom: number
}

interface UiState {
  job: JobState
  backend: BackendStatus
  health: HealthDto | null
  selectedModel: string | null
  helpOpen: boolean
  leftPanelOpen: boolean
  rightPanelOpen: boolean
  spectrumSettingsOpen: boolean
  /** Legend, readings and octave table below the Spectrum chart. */
  spectrumDetailsOpen: boolean
  /** All controls hidden so the visualization fills the window. The panel choices above are kept as they are. */
  controlsHidden: boolean
  cameraResetToken: number
  focusToken: number
  viewMode: ViewMode
  /** The WebGL scene kept loaded while Spectrum is open. */
  sceneView: 'universe' | 'soundstage'
  stagePerspective: StagePerspective
  /** Increments on every perspective request, so choosing the same one again moves the camera back. */
  stagePerspectiveToken: number
  /** Part of the window not covered by panels or the legend while the Soundstage shows (CSS pixels). */
  stageViewport: ScreenRect | null
  quality: QualityLevel
  fps: number
  toasts: Toast[]
  /** Text for the polite live region (meaningful events only). */
  announcement: string
  setJob: (patch: Partial<JobState>) => void
  resetJob: () => void
  setBackend: (status: BackendStatus, health: HealthDto | null) => void
  setSelectedModel: (model: string) => void
  setHelpOpen: (open: boolean) => void
  togglePanel: (side: 'left' | 'right') => void
  setSpectrumDetailsOpen: (open: boolean) => void
  toggleControls: () => void
  requestCameraReset: () => void
  requestFocus: () => void
  setViewMode: (mode: ViewMode) => void
  setStagePerspective: (perspective: StagePerspective) => void
  setStageViewport: (rect: ScreenRect | null) => void
  setQuality: (quality: QualityLevel) => void
  setFps: (fps: number) => void
  pushToast: (kind: Toast['kind'], message: string) => void
  dismissToast: (id: number) => void
  announce: (message: string) => void
}

const IDLE_JOB: JobState = {
  phase: 'idle',
  progress: null,
  stage: '',
  fileName: null,
  error: null,
  trackId: null,
  canCancel: false,
}

let toastId = 0

/** Narrow windows start with side panels closed so the scene stays visible; users can still open them. */
export function initialPanels(width: number): { left: boolean; right: boolean } {
  return { left: width >= 760, right: width >= 1100 }
}

const startPanels = initialPanels(typeof window === 'undefined' ? 1440 : window.innerWidth)

export const useUiStore = create<UiState>()((set) => ({
  job: IDLE_JOB,
  backend: 'unknown',
  health: null,
  selectedModel: null,
  helpOpen: false,
  leftPanelOpen: startPanels.left,
  rightPanelOpen: startPanels.right,
  spectrumSettingsOpen: false,
  spectrumDetailsOpen: true,
  controlsHidden: false,
  cameraResetToken: 0,
  focusToken: 0,
  viewMode: 'universe',
  sceneView: 'universe',
  stagePerspective: 'front',
  stagePerspectiveToken: 0,
  stageViewport: null,
  quality: 'high',
  fps: 0,
  toasts: [],
  announcement: '',
  setJob: (patch) => set((s) => ({ job: { ...s.job, ...patch } })),
  resetJob: () => set({ job: IDLE_JOB }),
  setBackend: (backend, health) =>
    set((s) => ({
      backend,
      health,
      selectedModel: s.selectedModel ?? health?.default_model ?? null,
    })),
  setSelectedModel: (selectedModel) => set({ selectedModel }),
  setHelpOpen: (helpOpen) => set({ helpOpen }),
  togglePanel: (side) => set((s) => {
    if (side === 'left') return { leftPanelOpen: !s.leftPanelOpen }
    if (s.viewMode === 'spectrum') return { spectrumSettingsOpen: !s.spectrumSettingsOpen }
    return { rightPanelOpen: !s.rightPanelOpen }
  }),
  setSpectrumDetailsOpen: (spectrumDetailsOpen) => set({ spectrumDetailsOpen }),
  toggleControls: () => set((s) => ({
    controlsHidden: !s.controlsHidden,
    announcement: s.controlsHidden ? 'Controls shown.' : 'Controls hidden. Press C or Show controls to bring them back.',
  })),
  requestCameraReset: () => set((s) => ({ cameraResetToken: s.cameraResetToken + 1 })),
  requestFocus: () => set((s) => ({ focusToken: s.focusToken + 1 })),
  setViewMode: (viewMode) => set(viewMode === 'spectrum' ? { viewMode } : { viewMode, sceneView: viewMode }),
  setStagePerspective: (stagePerspective) =>
    set((s) => ({ stagePerspective, stagePerspectiveToken: s.stagePerspectiveToken + 1 })),
  setStageViewport: (rect) =>
    set((s) => {
      const old = s.stageViewport
      if (old && rect && (['left', 'top', 'right', 'bottom'] as const).every((k) => Math.abs(old[k] - rect[k]) < 1)) return s
      return { stageViewport: rect }
    }),
  setQuality: (quality) => set({ quality }),
  setFps: (fps) => set({ fps }),
  pushToast: (kind, message) =>
    set((s) => ({ toasts: [...s.toasts.slice(-3), { id: ++toastId, kind, message }] })),
  dismissToast: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),
  announce: (message) => set({ announcement: message }),
}))
