import { useEffect, useMemo } from 'react'
import * as THREE from 'three'
import type { QualityLevel } from '../state/uiStore'

/** Creates a THREE.Color per palette entry and keeps them in sync. */
export function usePaletteColors(hexes: string[]): THREE.Color[] {
  const key = hexes.join('|')
  return useMemo(() => hexes.map((h) => new THREE.Color(h)), [key])
}

/** Disposes a geometry/material created with useMemo when it changes or unmounts. */
export function useDisposable<T extends { dispose: () => void }>(resource: T): T {
  useEffect(() => () => resource.dispose(), [resource])
  return resource
}

export function detailValue<T>(detail: QualityLevel, values: Record<QualityLevel, T>): T {
  return values[detail]
}

/** Scales a particle budget with a floor so visuals never disappear entirely. */
export function budget(base: number, density: number, min = 32): number {
  return Math.max(min, Math.round(base * density))
}
