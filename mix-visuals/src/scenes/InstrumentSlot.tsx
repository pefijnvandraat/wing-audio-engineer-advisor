import { Html } from '@react-three/drei'
import { useFrame, type ThreeEvent } from '@react-three/fiber'
import { useEffect, useMemo, useRef } from 'react'
import * as THREE from 'three'
import { analysisEngine } from '../app/controller'
import { createAudioFeatures } from '../audio/types'
import { paletteFor } from '../instruments/palettes'
import { getInstrument } from '../instruments/registry'
import type { InstrumentDynamics } from '../instruments/types'
import { useSettingsStore } from '../state/settingsStore'
import { useStemsStore, type StemUiState } from '../state/stemsStore'
import type { QualityLevel } from '../state/uiStore'
import { orbitClock, slotPositions } from './slotRegistry'
import { orbitPosition } from './orbitLayout'
import { labelTarget } from '../wing/labelTarget'
import { notifySelection, useAlerts } from '../wing/alerts'
import { useWingPreferences } from '../wing/preferences'

interface InstrumentSlotProps {
  stem: StemUiState
  index: number
  count: number
  audible: boolean
  selected: boolean
  hovered: boolean
  density: number
  detail: QualityLevel
}

const HALO_COLOR = new THREE.Color('#ffffff')

/**
 * Core wrapper around every instrument visual: orbital placement, prominence,
 * picking, highlight halo and label. The visual itself only receives the
 * normalized {@link InstrumentVisualProps}.
 */
export function InstrumentSlot({ stem, index, count, audible, selected, hovered, density, detail }: InstrumentSlotProps) {
  const definition = getInstrument(stem.kind)
  const theme = useSettingsStore((s) => s.theme)
  const showLabels = useSettingsStore((s) => s.showLabels)
  const palette = paletteFor(theme, stem.kind)
  const select = useStemsStore((s) => s.select)
  const hover = useStemsStore((s) => s.hover)
  const alert = useAlerts((s) => s.alerts[stem.id])
  const reducedMotion = useWingPreferences((s) => s.reducedMotion)

  const groupRef = useRef<THREE.Group>(null)
  const innerRef = useRef<THREE.Group>(null)
  const haloRef = useRef<THREE.Mesh>(null)
  const dynamics = useRef<InstrumentDynamics>({ emphasis: 0, brightness: 1, motion: 1 })
  const fallbackFeatures = useMemo(() => createAudioFeatures(), [])
  const features = analysisEngine.getFeatures(stem.id) ?? fallbackFeatures
  const target = useMemo<[number, number, number]>(() => [0, 0, 0], [])
  const worldPos = useMemo(() => new THREE.Vector3(), [])
  const initialized = useRef(false)

  useEffect(() => {
    slotPositions.set(stem.id, worldPos)
    return () => {
      slotPositions.delete(stem.id)
    }
  }, [stem.id, worldPos])

  useFrame((_, dt) => {
    const group = groupRef.current
    if (!group) return
    const step = Math.min(dt, 0.1)
    const settings = useSettingsStore.getState()
    const d = dynamics.current
    const prominence = Math.min(1, features.activity * 1.1)
    orbitPosition(index, count, orbitClock.rotation, prominence, target)
    if (!initialized.current) {
      group.position.set(target[0], target[1], target[2])
      initialized.current = true
    } else {
      const k = 1 - Math.exp(-step * 1.8)
      group.position.x += (target[0] - group.position.x) * k
      group.position.y += (target[1] - group.position.y) * k
      group.position.z += (target[2] - group.position.z) * k
    }
    worldPos.copy(group.position)

    const targetEmphasis = selected ? 1 : hovered ? 0.55 : 0
    d.emphasis += (targetEmphasis - d.emphasis) * (1 - Math.exp(-step * 8))
    const targetBrightness = audible ? 1 : 0.28
    d.brightness += (targetBrightness - d.brightness) * (1 - Math.exp(-step * 5))
    d.motion = useWingPreferences.getState().reducedMotion ? 0 : settings.animationIntensity

    const inner = innerRef.current
    if (inner) {
      const s = 0.85 + prominence * 0.25 + d.emphasis * 0.08
      inner.scale.setScalar(inner.scale.x + (s - inner.scale.x) * (1 - Math.exp(-step * 3)))
    }
    const halo = haloRef.current
    if (halo) {
      halo.visible = d.emphasis > 0.02
      halo.rotation.z += step * 0.6
      halo.rotation.x = Math.PI / 2 + Math.sin(performance.now() * 0.0004) * 0.25
      const mat = halo.material as THREE.MeshBasicMaterial
      mat.opacity = d.emphasis * 0.75
      halo.scale.setScalar(definition.radius * (1.25 + Math.sin(performance.now() * 0.003) * 0.03))
    }
  }, -1)

  const onClick = (e: ThreeEvent<MouseEvent>) => {
    e.stopPropagation()
    select(stem.id)
    notifySelection(stem.id, false)
  }
  const onContextMenu = (e: ThreeEvent<MouseEvent>) => {
    e.stopPropagation()
    e.nativeEvent.preventDefault()
    select(stem.id)
    notifySelection(stem.id, true, e.nativeEvent.clientX, e.nativeEvent.clientY)
  }
  const onOver = (e: ThreeEvent<PointerEvent>) => {
    e.stopPropagation()
    hover(stem.id)
    document.body.style.cursor = 'pointer'
  }
  const onOut = () => {
    hover(null)
    document.body.style.cursor = ''
  }

  const Visual = definition.Component
  const labelVisible = (showLabels && count <= 8) || selected || hovered || alert?.feedback || alert?.critical || alert?.high

  return (
    <group ref={groupRef} visible={stem.visible} name={`instrument-${stem.id}`} scale={Math.min(1, 12 / count)}>
      <group ref={innerRef}>
        <Visual
          features={features}
          global={analysisEngine.global}
          palette={palette}
          dynamics={dynamics}
          density={density}
          detail={detail}
        />
      </group>
      {stem.visible && (
        <mesh onClick={onClick} onContextMenu={onContextMenu} onPointerOver={onOver} onPointerOut={onOut}>
          <sphereGeometry args={[definition.radius, 16, 12]} />
          <meshBasicMaterial transparent opacity={0} depthWrite={false} colorWrite={false} />
        </mesh>
      )}
      {stem.visible && (alert?.critical || alert?.high) && (
        <mesh rotation={[Math.PI / 2, 0, 0]}>
          <torusGeometry args={[definition.radius * 1.2, 0.065, 8, 128]} />
          <meshBasicMaterial color={alert.critical ? '#ff4141' : '#ff9d26'} toneMapped={false} />
        </mesh>
      )}
      <mesh ref={haloRef} visible={false}>
        <torusGeometry args={[1, 0.018, 8, 128]} />
        <meshBasicMaterial
          color={HALO_COLOR}
          transparent
          opacity={0}
          depthWrite={false}
          blending={THREE.AdditiveBlending}
          toneMapped={false}
        />
      </mesh>
      {stem.visible && labelVisible && (
        <Html
          portal={labelTarget}
          position={[0, definition.radius + 0.6, 0]}
          center
          zIndexRange={[20, 0]}
          style={{ pointerEvents: 'none' }}
        >
          <div className={`instrument-label${selected ? ' is-selected' : ''}${audible ? '' : ' is-muted'}`}>
            <span className="instrument-label-dot" style={{ background: palette.primary }} />
            {stem.label}
            {!audible && <span className="instrument-label-state"> (muted)</span>}
            {alert?.feedback && <span className={`wing-feedback-marker${reducedMotion ? ' is-reduced' : ''}`}>! Possible feedback</span>}
          </div>
        </Html>
      )}
    </group>
  )
}
