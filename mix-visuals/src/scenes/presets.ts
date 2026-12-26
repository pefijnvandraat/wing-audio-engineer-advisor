import type { ThemeId } from '../instruments/palettes'

export type PresetId = 'cosmic' | 'neon' | 'crystal'

export interface EnvironmentStyle {
  /** Background gradient: zenith and horizon colours. */
  skyTop: string
  skyBottom: string
  fogColor: string
  fogDensity: number
  starColor: string
  nebulaA: string
  nebulaB: string
  coreColor: string
  /** Synthwave-style glowing grid floor. */
  grid: boolean
  gridColor: string
  /** Floating background crystal shards. */
  shards: boolean
  shardColor: string
  /** Strength of the RGB-split lens effect. */
  chromatic: number
  vignette: number
}

export interface PresetDefinition {
  id: PresetId
  name: string
  description: string
  theme: ThemeId
  bloom: number
  animationIntensity: number
  environment: EnvironmentStyle
}

export const PRESETS: Record<PresetId, PresetDefinition> = {
  cosmic: {
    id: 'cosmic',
    name: 'Cosmic Symphony',
    description: 'A galaxy of luminous orbs, flowing ribbons and drifting stardust.',
    theme: 'spectral',
    bloom: 1.2,
    animationIntensity: 1,
    environment: {
      skyTop: '#05030f',
      skyBottom: '#120a2e',
      fogColor: '#07041a',
      fogDensity: 0.012,
      starColor: '#cfe8ff',
      nebulaA: '#4c1d95',
      nebulaB: '#0e7490',
      coreColor: '#c4b5fd',
      grid: false,
      gridColor: '#7c3aed',
      shards: false,
      shardColor: '#93c5fd',
      chromatic: 0,
      vignette: 0.55,
    },
  },
  neon: {
    id: 'neon',
    name: 'Neon Energy',
    description: 'Vivid colours, geometric grids and energetic motion.',
    theme: 'neon',
    bloom: 1.7,
    animationIntensity: 1.35,
    environment: {
      skyTop: '#020008',
      skyBottom: '#1a0026',
      fogColor: '#0a0012',
      fogDensity: 0.016,
      starColor: '#ff9df5',
      nebulaA: '#ff00aa',
      nebulaB: '#00e5ff',
      coreColor: '#ff4fd8',
      grid: true,
      gridColor: '#ff00d4',
      shards: false,
      shardColor: '#00f0ff',
      chromatic: 0.0012,
      vignette: 0.7,
    },
  },
  crystal: {
    id: 'crystal',
    name: 'Harmonic Crystal',
    description: 'Elegant crystalline structures, smooth waves and soft light.',
    theme: 'crystal',
    bloom: 0.85,
    animationIntensity: 0.8,
    environment: {
      skyTop: '#060b1a',
      skyBottom: '#1b2a4a',
      fogColor: '#0b1328',
      fogDensity: 0.01,
      starColor: '#e0f2fe',
      nebulaA: '#1e3a8a',
      nebulaB: '#6d28d9',
      coreColor: '#e0f2fe',
      grid: false,
      gridColor: '#93c5fd',
      shards: true,
      shardColor: '#bfdbfe',
      chromatic: 0,
      vignette: 0.45,
    },
  },
}

export const PRESET_ORDER: PresetId[] = ['cosmic', 'neon', 'crystal']
