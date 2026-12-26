import type { StemKind } from '../audio/types'

export type ThemeId = 'spectral' | 'neon' | 'crystal' | 'ember'

export interface InstrumentPalette {
  primary: string
  secondary: string
  accent: string
}

export interface ThemeDefinition {
  id: ThemeId
  name: string
  palettes: Record<StemKind, InstrumentPalette>
}

const spectral: Record<StemKind, InstrumentPalette> = {
  vocals: { primary: '#22d3ee', secondary: '#8b5cf6', accent: '#e879f9' },
  drums: { primary: '#fb923c', secondary: '#ef4444', accent: '#fde047' },
  bass: { primary: '#2563eb', secondary: '#7e22ce', accent: '#60a5fa' },
  piano: { primary: '#f8fafc', secondary: '#fbbf24', accent: '#93c5fd' },
  guitar: { primary: '#22c55e', secondary: '#2dd4bf', accent: '#a7f3d0' },
  strings: { primary: '#f59e0b', secondary: '#fbbf24', accent: '#fde68a' },
  other: { primary: '#f472b6', secondary: '#6366f1', accent: '#fbcfe8' },
  mix: { primary: '#e0f2fe', secondary: '#a78bfa', accent: '#22d3ee' },
}

const neon: Record<StemKind, InstrumentPalette> = {
  vocals: { primary: '#00f0ff', secondary: '#b000ff', accent: '#ff00d4' },
  drums: { primary: '#ff5e00', secondary: '#ff0040', accent: '#ffe600' },
  bass: { primary: '#0050ff', secondary: '#8a00ff', accent: '#00b3ff' },
  piano: { primary: '#ffffff', secondary: '#ffd000', accent: '#7df9ff' },
  guitar: { primary: '#00ff6a', secondary: '#00ffd5', accent: '#b6ff00' },
  strings: { primary: '#ffb000', secondary: '#ff7a00', accent: '#fff200' },
  other: { primary: '#ff2bd6', secondary: '#6b2bff', accent: '#ff9de6' },
  mix: { primary: '#ffffff', secondary: '#ff00d4', accent: '#00f0ff' },
}

const crystal: Record<StemKind, InstrumentPalette> = {
  vocals: { primary: '#a5f3fc', secondary: '#c4b5fd', accent: '#f5d0fe' },
  drums: { primary: '#fdba74', secondary: '#fca5a5', accent: '#fef08a' },
  bass: { primary: '#93c5fd', secondary: '#a78bfa', accent: '#dbeafe' },
  piano: { primary: '#ffffff', secondary: '#fde68a', accent: '#bfdbfe' },
  guitar: { primary: '#86efac', secondary: '#99f6e4', accent: '#d1fae5' },
  strings: { primary: '#fcd34d', secondary: '#fde68a', accent: '#fef3c7' },
  other: { primary: '#fbcfe8', secondary: '#c7d2fe', accent: '#fce7f3' },
  mix: { primary: '#f0f9ff', secondary: '#ddd6fe', accent: '#a5f3fc' },
}

const ember: Record<StemKind, InstrumentPalette> = {
  vocals: { primary: '#f9a8d4', secondary: '#c084fc', accent: '#fecdd3' },
  drums: { primary: '#f97316', secondary: '#dc2626', accent: '#facc15' },
  bass: { primary: '#7c3aed', secondary: '#be185d', accent: '#a78bfa' },
  piano: { primary: '#fff7ed', secondary: '#f59e0b', accent: '#fdba74' },
  guitar: { primary: '#84cc16', secondary: '#eab308', accent: '#d9f99d' },
  strings: { primary: '#ea580c', secondary: '#f59e0b', accent: '#fed7aa' },
  other: { primary: '#fb7185', secondary: '#9333ea', accent: '#fecdd3' },
  mix: { primary: '#fff7ed', secondary: '#f97316', accent: '#f43f5e' },
}

export const THEMES: Record<ThemeId, ThemeDefinition> = {
  spectral: { id: 'spectral', name: 'Spectral (default)', palettes: spectral },
  neon: { id: 'neon', name: 'Neon', palettes: neon },
  crystal: { id: 'crystal', name: 'Crystal pastel', palettes: crystal },
  ember: { id: 'ember', name: 'Ember', palettes: ember },
}

export function paletteFor(theme: ThemeId, kind: StemKind): InstrumentPalette {
  return (THEMES[theme] ?? THEMES.spectral).palettes[kind] ?? spectral.other
}
