import type { ComponentType, RefObject } from 'react'
import type { AudioFeatures, GlobalFeatures, StemKind } from '../audio/types'
import type { QualityLevel } from '../state/uiStore'
import type { InstrumentPalette } from './palettes'

/**
 * Per-frame values the scene computes for an instrument and shares with its
 * visual through a ref (so they never trigger React re-renders).
 */
export interface InstrumentDynamics {
  /** 0..1 highlight amount (selected or hovered). */
  emphasis: number
  /** 0..1 brightness multiplier; lowered when the stem is not audible. */
  brightness: number
  /** User "animation intensity" multiplier (0..2). */
  motion: number
}

/**
 * The single interface every instrument visualization receives.
 *
 * `features` and `global` are live objects updated in place once per frame by
 * the analysis engine; read them inside `useFrame`, never during render.
 */
export interface InstrumentVisualProps {
  features: AudioFeatures
  global: GlobalFeatures
  palette: InstrumentPalette
  dynamics: RefObject<InstrumentDynamics>
  /** Particle budget multiplier (quality level x user particle density). */
  density: number
  /** Geometry detail level chosen by the adaptive quality system. */
  detail: QualityLevel
}

export interface InstrumentDefinition {
  kind: StemKind
  /** Short description of the visual identity (shown in the UI). */
  visual: string
  /** Approximate radius used for layout, picking and the selection halo. */
  radius: number
  Component: ComponentType<InstrumentVisualProps>
}
