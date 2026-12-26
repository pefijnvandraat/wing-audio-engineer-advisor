import { Html } from '@react-three/drei'
import { useFrame, type ThreeEvent } from '@react-three/fiber'
import { useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import * as THREE from 'three'
import { analysisEngine } from '../../app/controller'
import { paletteFor } from '../../instruments/palettes'
import { useSettingsStore } from '../../state/settingsStore'
import { isAudible, useStemsStore, type StemUiState } from '../../state/stemsStore'
import { useUiStore } from '../../state/uiStore'
import { labelTarget } from '../../wing/labelTarget'
import { notifySelection, useAlerts } from '../../wing/alerts'
import { useWingPreferences } from '../../wing/preferences'
import {
  depthToZ,
  formatHz,
  FREQ_TICKS,
  freqToY,
  panToX,
  STAGE_DEPTH,
  STAGE_HEIGHT,
  STAGE_WIDTH,
  stagePositions,
} from './stageLayout'

const VERTEX = /* glsl */ `
attribute float aEnergy;
varying float vEnergy;
varying float vFacing;
void main() {
  vec3 s = vec3(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz), length(instanceMatrix[2].xyz));
  vec4 world = modelMatrix * instanceMatrix * vec4(position, 1.0);
  vec3 n = normalize(mat3(modelMatrix) * (normal / max(s, vec3(1e-4))));
  vFacing = abs(dot(n, normalize(cameraPosition - world.xyz)));
  vEnergy = aEnergy;
  gl_Position = projectionMatrix * viewMatrix * world;
}
`

const FRAGMENT = /* glsl */ `
uniform vec3 uColor;
uniform vec3 uCore;
uniform float uOpacity;
varying float vEnergy;
varying float vFacing;
void main() {
  float core = pow(vFacing, 2.2);
  float a = vEnergy * (0.1 + 0.9 * core) * uOpacity;
  vec3 color = mix(uColor, uCore, core * vEnergy * 0.55);
  gl_FragColor = vec4(color, a);
}
`

function createGlowMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    vertexShader: VERTEX,
    fragmentShader: FRAGMENT,
    uniforms: {
      uColor: { value: new THREE.Color() },
      uCore: { value: new THREE.Color('#ffffff') },
      uOpacity: { value: 1 },
    },
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    toneMapped: false,
  })
}

const dummy = new THREE.Object3D()
const ZERO = new THREE.Matrix4().makeScale(0, 0, 0)

interface LabelSlot {
  anchor: THREE.Vector3
  el: HTMLDivElement | null
  order: number
  priority: number
  offset: number
  width: number
  height: number
}

/** Stem labels currently on screen, so labels of stems at the same place can be stacked instead of covering each other. */
const labelSlots = new Map<string, LabelSlot>()

interface StemCloudProps {
  stem: StemUiState
  order: number
  bands: number
  audible: boolean
  selected: boolean
  hovered: boolean
  dimmed: boolean
}

/**
 * One stem in the Soundstage: a glowing shape per frequency band, placed by
 * the band's stereo position (x) and frequency (y), stretched by its stereo
 * width and lit by its loudness. All bands share the stem's depth estimate (z);
 * the less certain the estimate, the longer the shape along the depth axis.
 */
function StemCloud({ stem, order, bands, audible, selected, hovered, dimmed }: StemCloudProps) {
  const theme = useSettingsStore((s) => s.theme)
  const showLabels = useSettingsStore((s) => s.showLabels)
  const palette = paletteFor(theme, stem.kind)
  const select = useStemsStore((s) => s.select)
  const hover = useStemsStore((s) => s.hover)
  const stemCount = useStemsStore((s) => s.stems.length)
  const alert = useAlerts((s) => s.alerts[stem.id])
  const reducedMotion = useWingPreferences((s) => s.reducedMotion)

  const meshRef = useRef<THREE.InstancedMesh>(null)
  const labelRef = useRef<THREE.Group>(null)
  const markerRef = useRef<THREE.Mesh>(null)
  const state = useRef({ z: 0, spread: 2, opacity: 1, started: false })
  const centre = useMemo(() => new THREE.Vector3(0, STAGE_HEIGHT / 2, 0), [])
  const slot = useMemo<LabelSlot>(
    () => ({ anchor: new THREE.Vector3(), el: null, order: 0, priority: 0, offset: 0, width: 0, height: 0 }),
    [],
  )
  slot.order = order
  slot.priority = selected ? 2 : hovered ? 1 : 0
  useEffect(() => {
    labelSlots.set(stem.id, slot)
    return () => {
      labelSlots.delete(stem.id)
    }
  }, [stem.id, slot])

  const geometry = useMemo(() => {
    const g = new THREE.IcosahedronGeometry(1, 2)
    g.setAttribute('aEnergy', new THREE.InstancedBufferAttribute(new Float32Array(bands), 1).setUsage(THREE.DynamicDrawUsage))
    return g
  }, [bands])
  const material = useMemo(createGlowMaterial, [])
  useEffect(() => () => geometry.dispose(), [geometry])
  useEffect(() => () => material.dispose(), [material])
  // Placement changes every frame: a dynamic buffer avoids a graphics-driver stall on each upload.
  useLayoutEffect(() => {
    meshRef.current?.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
  }, [geometry, material, bands, stem.visible])
  useEffect(() => {
    material.uniforms.uColor.value.set(palette.primary)
    material.uniforms.uCore.value.set(palette.accent).lerp(new THREE.Color('#ffffff'), 0.5)
  }, [material, palette.primary, palette.accent])

  useEffect(() => {
    stagePositions.set(stem.id, centre)
    return () => {
      stagePositions.delete(stem.id)
    }
  }, [stem.id, centre])

  useFrame((_, dt) => {
    const mesh = meshRef.current
    const f = analysisEngine.getStage(stem.id)
    const layout = analysisEngine.stageLayout
    if (!mesh || !f || !layout) return
    const step = Math.min(dt, 0.1)
    const s = state.current
    const showDepth = useSettingsStore.getState().stageShowDepth
    const hasDepth = showDepth && f.depthConfidence !== 'none'
    const zTarget = hasDepth ? depthToZ(f.depth) : 0
    const spreadTarget = !showDepth ? 0.35 : f.depthConfidence === 'medium' ? 0.6 : f.depthConfidence === 'low' ? 1.4 : 2.6
    const k = s.started ? 1 - Math.exp(-step * 2.5) : 1
    s.z += (zTarget - s.z) * k
    s.spread += (spreadTarget - s.spread) * k
    s.started = true

    const energy = geometry.getAttribute('aEnergy') as THREE.InstancedBufferAttribute
    const bandHeight = STAGE_HEIGHT / layout.count
    const count = Math.min(bands, layout.count)
    for (let b = 0; b < count; b++) {
      const e = f.energy[b]
      energy.array[b] = e
      if (e < 0.015) {
        mesh.setMatrixAt(b, ZERO)
        continue
      }
      dummy.position.set(panToX(f.pan[b]), freqToY(layout.centerHz[b], layout.topHz), s.z)
      dummy.scale.set(0.4 + f.width[b] * 3.4 + e * 0.6, bandHeight * (0.45 + 0.45 * e), s.spread * (0.45 + 0.55 * e))
      dummy.updateMatrix()
      mesh.setMatrixAt(b, dummy.matrix)
    }
    mesh.instanceMatrix.needsUpdate = true
    energy.needsUpdate = true

    const emphasis = selected ? 1.35 : hovered ? 1.15 : 1
    // Seen from above, all frequency bands of a stem stack up on each other: dim them so they do not saturate.
    const stacking = useUiStore.getState().stagePerspective === 'top' ? 0.25 : 1
    const targetOpacity = (audible ? (dimmed ? 0.45 : 1) : 0.22) * emphasis * stacking
    s.opacity += (targetOpacity - s.opacity) * (1 - Math.exp(-step * 6))
    material.uniforms.uOpacity.value = s.opacity

    if (f.centerHz > 0) centre.set(panToX(f.centerPan), freqToY(f.centerHz, layout.topHz), s.z)
    slot.anchor.set(centre.x, Math.min(STAGE_HEIGHT + 0.4, centre.y + 0.9), centre.z)
    labelRef.current?.position.copy(slot.anchor)
    const marker = markerRef.current
    if (marker) {
      marker.visible = f.centerHz > 0
      marker.position.set(centre.x, 0.03, s.z)
      marker.scale.set(0.5 + f.overallWidth * 3.4, 0.5 + s.spread * 0.4, 1)
      const m = marker.material as THREE.MeshBasicMaterial
      m.opacity = Math.min(0.9, (0.15 + f.level * 0.6) * s.opacity)
    }
  })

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

  if (!stem.visible) return null
  const labelVisible = (showLabels && stemCount <= 8) || selected || hovered || alert?.feedback || alert?.critical || alert?.high
  return (
    <group name={`soundstage-${stem.id}`}>
      <instancedMesh
        ref={meshRef}
        args={[geometry, material, bands]}
        frustumCulled={false}
        onClick={onClick}
        onContextMenu={onContextMenu}
        onPointerOver={onOver}
        onPointerOut={onOut}
      />
      <mesh ref={markerRef} rotation-x={-Math.PI / 2} visible={false}>
        <ringGeometry args={[0.82, 1, 48]} />
        <meshBasicMaterial
          color={palette.primary}
          transparent
          opacity={0}
          depthWrite={false}
          blending={THREE.AdditiveBlending}
          toneMapped={false}
          side={THREE.DoubleSide}
        />
      </mesh>
      <group ref={labelRef}>
        {labelVisible && (
          <Html portal={labelTarget} center zIndexRange={[20, 0]} style={{ pointerEvents: 'none' }}>
            <div
              ref={(el) => {
                slot.el = el
                slot.width = 0
              }}
              style={{ transform: `translateY(${-slot.offset}px)` }}
            >
              <div className={`instrument-label${selected ? ' is-selected' : ''}${audible ? '' : ' is-muted'}`}>
                <span className="instrument-label-dot" style={{ background: palette.primary }} />
                {stem.label}
                {!audible && <span className="instrument-label-state"> (muted)</span>}
                {alert?.feedback && <span className={`wing-feedback-marker${reducedMotion ? ' is-reduced' : ''}`}>! Possible feedback</span>}
              </div>
            </div>
          </Html>
        )}
      </group>
    </group>
  )
}

function buildGrid(showDepth: boolean, topHz: number): { major: Float32Array; minor: Float32Array } {
  const major: number[] = []
  const minor: number[] = []
  const w = STAGE_WIDTH / 2
  const back = -STAGE_DEPTH / 2
  const front = STAGE_DEPTH / 2
  const line = (target: number[], a: [number, number, number], b: [number, number, number]) => target.push(...a, ...b)
  // Back wall: frequency lines and left / centre / right.
  for (const hz of FREQ_TICKS) {
    if (hz > topHz) continue
    const y = freqToY(hz, topHz)
    line([100, 1000, 10000].includes(hz) ? major : minor, [-w, y, back], [w, y, back])
  }
  line(major, [-w, STAGE_HEIGHT, back], [w, STAGE_HEIGHT, back])
  for (const x of [-w, w]) line(major, [x, 0, back], [x, STAGE_HEIGHT, back])
  line(minor, [0, 0, back], [0, STAGE_HEIGHT, back])
  // Floor: position lines running front to back, depth lines running left to right.
  for (const pan of [-1, -0.5, 0, 0.5, 1]) line(pan === 0 || Math.abs(pan) === 1 ? major : minor, [panToX(pan), 0, back], [panToX(pan), 0, front])
  line(major, [-w, 0, front], [w, 0, front])
  line(major, [-w, 0, back], [w, 0, back])
  if (showDepth) line(minor, [-w, 0, 0], [w, 0, 0])
  return { major: new Float32Array(major), minor: new Float32Array(minor) }
}

function StageGrid({ showDepth, topHz }: { showDepth: boolean; topHz: number }) {
  const { major, minor } = useMemo(() => {
    const g = buildGrid(showDepth, topHz)
    const make = (data: Float32Array) => {
      const geometry = new THREE.BufferGeometry()
      geometry.setAttribute('position', new THREE.BufferAttribute(data, 3))
      return geometry
    }
    return { major: make(g.major), minor: make(g.minor) }
  }, [showDepth, topHz])
  useEffect(
    () => () => {
      major.dispose()
      minor.dispose()
    },
    [major, minor],
  )
  return (
    <group name="soundstage-grid">
      <lineSegments geometry={major}>
        <lineBasicMaterial color="#a5b4fc" transparent opacity={0.28} depthWrite={false} toneMapped={false} />
      </lineSegments>
      <lineSegments geometry={minor}>
        <lineBasicMaterial color="#a5b4fc" transparent opacity={0.12} depthWrite={false} toneMapped={false} />
      </lineSegments>
    </group>
  )
}

function AxisLabel({
  position,
  children,
  align = 'center',
}: {
  position: [number, number, number]
  children: string
  align?: 'center' | 'right' | 'left'
}) {
  return (
    <Html portal={labelTarget} position={position} center zIndexRange={[10, 0]} style={{ pointerEvents: 'none' }}>
      <div aria-hidden="true" className={`stage-axis-label${align === 'center' ? '' : ` is-${align}`}`}>
        {children}
      </div>
    </Html>
  )
}

function StageLabels({ showDepth, topHz }: { showDepth: boolean; topHz: number }) {
  const perspective = useUiStore((s) => s.stagePerspective)
  const w = STAGE_WIDTH / 2
  const back = -STAGE_DEPTH / 2
  const front = STAGE_DEPTH / 2
  const ticks = FREQ_TICKS.filter((hz) => hz <= topHz)
  return (
    <group name="soundstage-labels">
      {perspective !== 'top' &&
        ticks.map((hz) => (
          <AxisLabel key={hz} position={[-w - 0.9, freqToY(hz, topHz), back]} align="right">
            {formatHz(hz)}
          </AxisLabel>
        ))}
      {perspective !== 'top' && (
        <AxisLabel position={[-w - 0.9, STAGE_HEIGHT + 0.75, back]} align="right">
          {`Frequency, up to ${formatHz(topHz)}`}
        </AxisLabel>
      )}
      {perspective !== 'side' && (
        <>
          <AxisLabel position={[-w, -0.55, front + 0.4]}>Left</AxisLabel>
          <AxisLabel position={[0, -0.55, front + 0.4]}>Centre</AxisLabel>
          <AxisLabel position={[w, -0.55, front + 0.4]}>Right</AxisLabel>
        </>
      )}
      {showDepth && (
        <>
          <AxisLabel position={[w + 0.8, 0, front]} align="left">
            Front · direct (estimate)
          </AxisLabel>
          <AxisLabel position={[w + 0.8, 0, back]} align="left">
            Back · diffuse (estimate)
          </AxisLabel>
        </>
      )}
    </group>
  )
}

/**
 * Stacks stem labels that would cover each other on screen (for example
 * several instruments in the centre at similar pitch). The selected label
 * keeps its place first, then hovered, then the instrument order.
 */
function LabelDeclutter() {
  const frame = useRef(0)
  const placed = useMemo<{ x: number; y: number; w: number; h: number }[]>(() => [], [])
  const v = useMemo(() => new THREE.Vector3(), [])
  useFrame(({ camera, size }, dt) => {
    frame.current++
    const slots = [...labelSlots.values()].filter((s) => s.el?.isConnected)
    slots.sort((a, b) => b.priority - a.priority || a.order - b.order)
    placed.length = 0
    const k = 1 - Math.exp(-Math.min(dt, 0.1) * 12)
    for (const s of slots) {
      const el = s.el as HTMLDivElement
      if (s.width === 0 || frame.current % 30 === 0) {
        s.width = el.offsetWidth || 80
        s.height = el.offsetHeight || 22
      }
      v.copy(s.anchor).project(camera)
      if (v.z > 1) continue
      const x = ((v.x + 1) / 2) * size.width
      const y = ((1 - v.y) / 2) * size.height
      let off = 0
      for (let tries = 0; tries < 8; tries++) {
        const clash = placed.some(
          (p) => Math.abs(p.x - x) < (p.w + s.width) / 2 + 4 && Math.abs(p.y - (y - off)) < (p.h + s.height) / 2 + 2,
        )
        if (!clash) break
        off += s.height + 3
      }
      placed.push({ x, y: y - off, w: s.width, h: s.height })
      s.offset = Math.abs(off - s.offset) < 0.5 ? off : s.offset + (off - s.offset) * k
      el.style.transform = `translateY(${-s.offset.toFixed(1)}px)`
    }
  })
  return null
}

/**
 * The Soundstage view: every visible stem placed by stereo position (left to
 * right), frequency (low to high) and an estimated depth (front to back).
 * Reads the same analysis as the Universe view; it never changes the audio.
 */
export function SoundstageScene() {
  const stems = useStemsStore((s) => s.stems)
  const selectedId = useStemsStore((s) => s.selectedId)
  const hoveredId = useStemsStore((s) => s.hoveredId)
  const showGrid = useSettingsStore((s) => s.stageShowGrid)
  const showDepth = useSettingsStore((s) => s.stageShowDepth)
  const layout = analysisEngine.stageLayout
  const bands = layout?.count ?? 0
  const topHz = layout?.topHz ?? 22000

  return (
    <group name="soundstage">
      {showGrid && <StageGrid showDepth={showDepth} topHz={topHz} />}
      {showGrid && <StageLabels showDepth={showDepth} topHz={topHz} />}
      {bands > 0 &&
        stems.map((stem, order) => (
          <StemCloud
            key={stem.id}
            stem={stem}
            order={order}
            bands={bands}
            audible={isAudible(stem, stems)}
            selected={selectedId === stem.id}
            hovered={hoveredId === stem.id}
            dimmed={selectedId !== null && selectedId !== stem.id}
          />
        ))}
      <LabelDeclutter />
    </group>
  )
}
