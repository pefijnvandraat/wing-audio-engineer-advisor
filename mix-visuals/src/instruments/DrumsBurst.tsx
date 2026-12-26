import { useFrame, useThree } from '@react-three/fiber'
import { useEffect, useMemo, useRef } from 'react'
import * as THREE from 'three'
import { POINT_SPRITE_FRAG } from '../shaders/chunks'
import { colorUniform, createAdditiveMaterial } from '../shaders/materials'
import { getGlowTexture } from '../utils/textures'
import { budget, useDisposable } from './shared'
import type { InstrumentVisualProps } from './types'

const particleVertex = /* glsl */ `
uniform float uPixelRatio;
attribute float aLife;
attribute float aSeed;
attribute float aHot;
varying float vLife;
varying float vHot;
void main() {
  vLife = aLife;
  vHot = aHot;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  float size = mix(0.16, 0.34, aHot) * (0.35 + aLife) * (0.7 + aSeed * 0.6);
  gl_PointSize = aLife > 0.0 ? size * uPixelRatio * (300.0 / -mv.z) : 0.0;
  gl_Position = projectionMatrix * mv;
}
`

const particleFragment = /* glsl */ `
uniform vec3 uRed;
uniform vec3 uOrange;
uniform vec3 uSpark;
uniform float uBrightness;
varying float vLife;
varying float vHot;
${POINT_SPRITE_FRAG}
void main() {
  if (vLife <= 0.0) discard;
  float a = mu_sprite(gl_PointCoord) * vLife;
  vec3 col = mix(uRed, uOrange, vLife) * 1.6 + uSpark * pow(vLife, 4.0) * (0.6 + vHot * 1.8);
  gl_FragColor = vec4(col * uBrightness * a, a);
}
`

const RING_COUNT = 5
const RING_LIFE = 0.8

/** Drums: transient-driven particle explosions with pulsating shockwaves. */
export function DrumsBurst({ features, palette, dynamics, density }: InstrumentVisualProps) {
  const pixelRatio = useThree((s) => s.viewport.dpr)
  const max = budget(1800, density, 200)
  const coreRef = useRef<THREE.Mesh>(null)
  const glowRef = useRef<THREE.Sprite>(null)
  const ringRefs = useRef<(THREE.Mesh | null)[]>([])

  const sim = useMemo(
    () => ({
      velocity: new Float32Array(max * 3),
      life: new Float32Array(max),
      maxLife: new Float32Array(max),
      cursor: 0,
      emberAccumulator: 0,
    }),
    [max],
  )

  const geometry = useDisposable(
    useMemo(() => {
      const g = new THREE.BufferGeometry()
      const seed = new Float32Array(max)
      for (let i = 0; i < max; i++) seed[i] = Math.random()
      g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(max * 3), 3).setUsage(THREE.DynamicDrawUsage))
      g.setAttribute('aLife', new THREE.BufferAttribute(new Float32Array(max), 1).setUsage(THREE.DynamicDrawUsage))
      g.setAttribute('aHot', new THREE.BufferAttribute(new Float32Array(max), 1).setUsage(THREE.DynamicDrawUsage))
      g.setAttribute('aSeed', new THREE.BufferAttribute(seed, 1))
      return g
    }, [max]),
  )

  const material = useDisposable(
    useMemo(
      () =>
        createAdditiveMaterial({
          vertexShader: particleVertex,
          fragmentShader: particleFragment,
          uniforms: {
            uPixelRatio: { value: 1 },
            uBrightness: { value: 1 },
            uRed: colorUniform('#ef4444'),
            uOrange: colorUniform('#fb923c'),
            uSpark: colorUniform('#fde047'),
          },
        }),
      [],
    ),
  )

  const ringGeometry = useDisposable(useMemo(() => new THREE.RingGeometry(0.9, 1, 96), []))
  const ringMaterials = useMemo(
    () =>
      Array.from(
        { length: RING_COUNT },
        () =>
          new THREE.MeshBasicMaterial({
            color: '#fb923c',
            transparent: true,
            opacity: 0,
            side: THREE.DoubleSide,
            depthWrite: false,
            blending: THREE.AdditiveBlending,
            toneMapped: false,
          }),
      ),
    [],
  )
  useEffect(() => () => ringMaterials.forEach((m) => m.dispose()), [ringMaterials])
  const rings = useMemo(
    () => Array.from({ length: RING_COUNT }, () => ({ age: RING_LIFE, strength: 0 })),
    [],
  )
  const ringCursor = useRef(0)
  const coreColor = useMemo(() => new THREE.Color(), [])
  const baseCore = useMemo(() => new THREE.Color(palette.primary), [palette.primary])

  useEffect(() => {
    material.uniforms.uRed.value.set(palette.secondary)
    material.uniforms.uOrange.value.set(palette.primary)
    material.uniforms.uSpark.value.set(palette.accent)
    ringMaterials.forEach((m, i) => m.color.set(i % 2 === 0 ? palette.primary : palette.accent))
  }, [palette, material, ringMaterials])

  const emit = (count: number, speed: number, hot: number) => {
    const pos = geometry.attributes.position.array as Float32Array
    const hotArr = geometry.attributes.aHot.array as Float32Array
    for (let k = 0; k < count; k++) {
      const i = sim.cursor
      sim.cursor = (sim.cursor + 1) % max
      const u = Math.random() * 2 - 1
      const phi = Math.random() * Math.PI * 2
      const s = Math.sqrt(1 - u * u)
      const dx = s * Math.cos(phi)
      const dy = u * 0.75
      const dz = s * Math.sin(phi)
      const v = speed * (0.55 + Math.random() * 0.45)
      pos[i * 3] = dx * 0.3
      pos[i * 3 + 1] = dy * 0.3
      pos[i * 3 + 2] = dz * 0.3
      sim.velocity[i * 3] = dx * v
      sim.velocity[i * 3 + 1] = dy * v
      sim.velocity[i * 3 + 2] = dz * v
      const life = (0.45 + Math.random() * 0.8) * (hot > 0.5 ? 1.25 : 0.7)
      sim.life[i] = life
      sim.maxLife[i] = life
      hotArr[i] = hot
    }
  }

  useFrame((_, dt) => {
    const d = dynamics.current
    const step = Math.min(dt, 0.05)
    if (features.onset) {
      const strength = features.onsetStrength
      const kick = features.low > features.high * 0.9
      const n = Math.round((kick ? 90 + strength * 230 : 40 + strength * 110) * Math.min(1.5, density) * (0.4 + 0.6 * d.motion))
      emit(n, (kick ? 5 + strength * 9 : 7 + strength * 8) * (0.5 + 0.5 * d.motion), kick ? 1 : 0)
      const ring = rings[ringCursor.current]
      const mesh = ringRefs.current[ringCursor.current]
      ringCursor.current = (ringCursor.current + 1) % RING_COUNT
      ring.age = 0
      ring.strength = 0.5 + strength * 0.5
      if (mesh) mesh.rotation.set(Math.PI / 2 + (Math.random() - 0.5) * 1.1, 0, (Math.random() - 0.5) * 1.1)
    }
    sim.emberAccumulator += features.level * 35 * density * step
    if (sim.emberAccumulator >= 1) {
      const n = Math.floor(sim.emberAccumulator)
      sim.emberAccumulator -= n
      emit(n, 1.2, 0)
    }

    const pos = geometry.attributes.position.array as Float32Array
    const lifeAttr = geometry.attributes.aLife.array as Float32Array
    const drag = Math.exp(-step * 2.4)
    for (let i = 0; i < max; i++) {
      if (sim.life[i] <= 0) {
        lifeAttr[i] = 0
        continue
      }
      sim.life[i] -= step
      const i3 = i * 3
      sim.velocity[i3] *= drag
      sim.velocity[i3 + 1] = sim.velocity[i3 + 1] * drag - step * 0.6
      sim.velocity[i3 + 2] *= drag
      pos[i3] += sim.velocity[i3] * step
      pos[i3 + 1] += sim.velocity[i3 + 1] * step
      pos[i3 + 2] += sim.velocity[i3 + 2] * step
      lifeAttr[i] = Math.max(0, sim.life[i] / sim.maxLife[i])
    }
    geometry.attributes.position.needsUpdate = true
    geometry.attributes.aLife.needsUpdate = true
    geometry.attributes.aHot.needsUpdate = true
    material.uniforms.uPixelRatio.value = pixelRatio
    material.uniforms.uBrightness.value = d.brightness

    rings.forEach((ring, i) => {
      const mesh = ringRefs.current[i]
      if (!mesh) return
      ring.age += step
      const alive = ring.age < RING_LIFE
      mesh.visible = alive
      if (!alive) return
      const k = ring.age / RING_LIFE
      mesh.scale.setScalar(0.6 + k * 6.5 * ring.strength * (0.5 + 0.5 * d.motion))
      ringMaterials[i].opacity = (1 - k) * (1 - k) * ring.strength * d.brightness
    })

    const core = coreRef.current
    if (core) {
      core.scale.setScalar(0.45 + (features.pulse * 0.55 + features.level * 0.25) * (0.5 + 0.5 * d.motion))
      core.rotation.x += step * (0.4 + features.pulse * 3)
      core.rotation.y += step * 0.6
      coreColor.copy(baseCore).multiplyScalar((0.9 + features.pulse * 4 + d.emphasis) * d.brightness)
      ;(core.material as THREE.MeshBasicMaterial).color.copy(coreColor)
    }
    const glow = glowRef.current
    if (glow) {
      glow.scale.setScalar(3 + features.pulse * 4 + features.level * 2)
      ;(glow.material as THREE.SpriteMaterial).opacity = (0.25 + features.pulse * 0.6) * d.brightness
    }
  })

  return (
    <group>
      <points geometry={geometry} material={material} frustumCulled={false} />
      <mesh ref={coreRef}>
        <icosahedronGeometry args={[1, 1]} />
        <meshBasicMaterial color={palette.primary} toneMapped={false} wireframe={false} />
      </mesh>
      {ringMaterials.map((m, i) => (
        <mesh
          key={i}
          ref={(el) => {
            ringRefs.current[i] = el
          }}
          geometry={ringGeometry}
          material={m}
          visible={false}
        />
      ))}
      <sprite ref={glowRef}>
        <spriteMaterial
          map={getGlowTexture()}
          color={palette.secondary}
          transparent
          depthWrite={false}
          blending={THREE.AdditiveBlending}
          toneMapped={false}
        />
      </sprite>
    </group>
  )
}
