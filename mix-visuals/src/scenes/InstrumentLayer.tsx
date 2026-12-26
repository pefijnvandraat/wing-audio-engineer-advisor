import { useFrame } from '@react-three/fiber'
import { useEffect, useMemo } from 'react'
import * as THREE from 'three'
import { analysisEngine } from '../app/controller'
import { MAX_STUDIO_PARTS } from '../audio/live/studio'
import { paletteFor } from '../instruments/palettes'
import { useSettingsStore } from '../state/settingsStore'
import { isAudible, useStemsStore } from '../state/stemsStore'
import { useUiStore } from '../state/uiStore'
import { InstrumentSlot } from './InstrumentSlot'
import { orbitClock, slotPositions } from './slotRegistry'

const QUALITY_DENSITY = { low: 0.35, medium: 0.65, high: 1 } as const

/** Places every available stem around the anchor and draws energy beams to the core. */
export function InstrumentLayer() {
  const stems = useStemsStore((s) => s.stems)
  const selectedId = useStemsStore((s) => s.selectedId)
  const hoveredId = useStemsStore((s) => s.hoveredId)
  const particleDensity = useSettingsStore((s) => s.particleDensity)
  const theme = useSettingsStore((s) => s.theme)
  const quality = useUiStore((s) => s.quality)
  const density = QUALITY_DENSITY[quality] * particleDensity

  const beams = useMemo(() => {
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(MAX_STUDIO_PARTS * 2 * 3), 3).setUsage(THREE.DynamicDrawUsage))
    g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(MAX_STUDIO_PARTS * 2 * 3), 3).setUsage(THREE.DynamicDrawUsage))
    g.setDrawRange(0, 0)
    return g
  }, [])
  const beamMaterial = useMemo(
    () =>
      new THREE.LineBasicMaterial({
        vertexColors: true,
        transparent: true,
        opacity: 0.9,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        toneMapped: false,
      }),
    [],
  )
  useEffect(
    () => () => {
      beams.dispose()
      beamMaterial.dispose()
    },
    [beams, beamMaterial],
  )
  const colors = useMemo(() => stems.map((s) => new THREE.Color(paletteFor(theme, s.kind).primary)), [stems, theme])

  useFrame((_, dt) => {
    const settings = useSettingsStore.getState()
    const g = analysisEngine.global
    orbitClock.rotation += Math.min(dt, 0.1) * 0.03 * settings.animationIntensity * (0.4 + g.intensity)

    const pos = beams.attributes.position.array as Float32Array
    const col = beams.attributes.color.array as Float32Array
    let n = 0
    stems.forEach((stem, i) => {
      const p = slotPositions.get(stem.id)
      const f = analysisEngine.getFeatures(stem.id)
      if (!p || !f || !stem.visible || n >= MAX_STUDIO_PARTS) return
      const strength = Math.min(1, f.activity * 0.5 + f.pulse * 0.4) * (isAudible(stem, stems) ? 1 : 0.2)
      const c = colors[i]
      pos.set([0, 0, 0, p.x, p.y, p.z], n * 6)
      col.set([c.r * strength * 0.8, c.g * strength * 0.8, c.b * strength * 0.8, c.r * strength * 0.15, c.g * strength * 0.15, c.b * strength * 0.15], n * 6)
      n++
    })
    beams.setDrawRange(0, n * 2)
    beams.attributes.position.needsUpdate = true
    beams.attributes.color.needsUpdate = true
  })

  return (
    <group>
      <lineSegments geometry={beams} material={beamMaterial} frustumCulled={false} />
      {stems.map((stem, index) => (
        <InstrumentSlot
          key={stem.id}
          stem={stem}
          index={index}
          count={stems.length}
          audible={isAudible(stem, stems)}
          selected={selectedId === stem.id}
          hovered={hoveredId === stem.id}
          density={density}
          detail={quality}
        />
      ))}
    </group>
  )
}
