import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { DEFAULT_STAGE_RESPONSE } from '../audio/analysis/soundstage'
import type { ThemeId } from '../instruments/palettes'
import { PRESETS, type PresetId } from '../scenes/presets'

export type Complexity = 'low' | 'medium' | 'high'

export interface VisualSettings {
  preset: PresetId
  theme: ThemeId
  /** Multiplier on particle counts (0.25 - 1.5). */
  particleDensity: number
  /** Multiplier on motion amplitude (0 - 2). */
  animationIntensity: number
  /** Bloom strength (0 - 3). */
  bloomIntensity: number
  /** Camera rotation / auto-orbit speed multiplier (0 - 2). */
  cameraSpeed: number
  /** Audio-to-visual sensitivity (0.25 - 3). */
  sensitivity: number
  /** Upper bound for scene detail. */
  complexity: Complexity
  /** Lower detail automatically when the frame rate drops. */
  adaptiveQuality: boolean
  autoOrbit: boolean
  showLabels: boolean
  showStats: boolean
  /** Soundstage: place stems front-to-back by the depth estimate (off = flat left/right x frequency picture). */
  stageShowDepth: boolean
  /** Soundstage: frequency, position and depth grid with labels. */
  stageShowGrid: boolean
  /** Soundstage: response time in seconds for position, width and loudness (0.15 - 3). */
  stageResponse: number
}

interface SettingsActions {
  update: (patch: Partial<VisualSettings>) => void
  applyPreset: (preset: PresetId) => void
  reset: () => void
}

export const DEFAULT_SETTINGS: VisualSettings = {
  preset: 'cosmic',
  theme: PRESETS.cosmic.theme,
  particleDensity: 1,
  animationIntensity: PRESETS.cosmic.animationIntensity,
  bloomIntensity: PRESETS.cosmic.bloom,
  cameraSpeed: 1,
  sensitivity: 1,
  complexity: 'high',
  adaptiveQuality: true,
  autoOrbit: false,
  showLabels: true,
  showStats: false,
  stageShowDepth: true,
  stageShowGrid: true,
  stageResponse: DEFAULT_STAGE_RESPONSE,
}

export const useSettingsStore = create<VisualSettings & SettingsActions>()(
  persist(
    (set) => ({
      ...DEFAULT_SETTINGS,
      update: (patch) => set(patch),
      applyPreset: (preset) => {
        const p = PRESETS[preset]
        set({ preset, theme: p.theme, bloomIntensity: p.bloom, animationIntensity: p.animationIntensity })
      },
      reset: () => set({ ...DEFAULT_SETTINGS }),
    }),
    {
      name: 'mu3d-settings',
      version: 1,
      partialize: ({ update: _u, applyPreset: _a, reset: _r, ...rest }) => rest,
    },
  ),
)
