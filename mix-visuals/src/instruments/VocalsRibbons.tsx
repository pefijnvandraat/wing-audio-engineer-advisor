import { useFrame } from '@react-three/fiber'
import { useEffect, useMemo, useRef } from 'react'
import * as THREE from 'three'
import { colorUniform, createAdditiveMaterial } from '../shaders/materials'
import { getGlowTexture } from '../utils/textures'
import { detailValue, useDisposable } from './shared'
import type { InstrumentVisualProps } from './types'

const ribbonVertex = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`

const ribbonFragment = /* glsl */ `
uniform vec3 uA;
uniform vec3 uB;
uniform vec3 uC;
uniform float uAlpha;
uniform float uBright;
varying vec2 vUv;
void main() {
  vec3 col = vUv.x < 0.5 ? mix(uA, uB, vUv.x * 2.0) : mix(uB, uC, (vUv.x - 0.5) * 2.0);
  float across = 1.0 - pow(abs(vUv.y * 2.0 - 1.0), 1.6);
  float ends = smoothstep(0.0, 0.12, vUv.x) * smoothstep(1.0, 0.86, vUv.x);
  float a = across * ends * uAlpha;
  gl_FragColor = vec4(col * uBright * (0.55 + across) * a, a);
}
`

interface Ribbon {
  geometry: THREE.BufferGeometry
  centers: Float32Array
}

function createRibbon(segments: number): Ribbon {
  const g = new THREE.BufferGeometry()
  const positions = new Float32Array(segments * 2 * 3)
  const uvs = new Float32Array(segments * 2 * 2)
  const index: number[] = []
  for (let s = 0; s < segments; s++) {
    const u = s / (segments - 1)
    uvs[s * 4] = u
    uvs[s * 4 + 1] = 0
    uvs[s * 4 + 2] = u
    uvs[s * 4 + 3] = 1
    if (s < segments - 1) {
      const a = s * 2
      index.push(a, a + 1, a + 2, a + 1, a + 3, a + 2)
    }
  }
  g.setAttribute('position', new THREE.BufferAttribute(positions, 3).setUsage(THREE.DynamicDrawUsage))
  g.setAttribute('uv', new THREE.BufferAttribute(uvs, 2))
  g.setIndex(index)
  return { geometry: g, centers: new Float32Array(segments * 3) }
}

/** Vocals: flowing luminous ribbons; amplitude follows the voice, waves follow its pitch. */
export function VocalsRibbons({ features, palette, dynamics, detail }: InstrumentVisualProps) {
  const ribbonCount = detailValue(detail, { low: 3, medium: 4, high: 5 })
  const segments = detailValue(detail, { low: 70, medium: 110, high: 160 })
  const glowRef = useRef<THREE.Sprite>(null)

  const ribbons = useMemo(
    () => Array.from({ length: ribbonCount }, () => createRibbon(segments)),
    [ribbonCount, segments],
  )
  useEffect(() => () => ribbons.forEach((r) => r.geometry.dispose()), [ribbons])

  const material = useDisposable(
    useMemo(
      () =>
        createAdditiveMaterial({
          vertexShader: ribbonVertex,
          fragmentShader: ribbonFragment,
          side: THREE.DoubleSide,
          uniforms: {
            uA: colorUniform('#22d3ee'),
            uB: colorUniform('#8b5cf6'),
            uC: colorUniform('#e879f9'),
            uAlpha: { value: 0.3 },
            uBright: { value: 1 },
          },
        }),
      [],
    ),
  )

  useEffect(() => {
    material.uniforms.uA.value.set(palette.primary)
    material.uniforms.uB.value.set(palette.secondary)
    material.uniforms.uC.value.set(palette.accent)
  }, [palette, material])

  const time = useRef(0)
  const tmp = useMemo(
    () => ({ tangent: new THREE.Vector3(), side: new THREE.Vector3(), up: new THREE.Vector3(0, 1, 0), cross: new THREE.Vector3() }),
    [],
  )

  useFrame((_, dt) => {
    const d = dynamics.current
    const level = features.level
    time.current += dt * (0.55 + level * 0.9 * d.motion)
    const t = time.current
    const amp = (0.18 + level * 1.5) * d.motion
    const freq = 1.4 + features.pitchNorm * 2.6
    const width = 0.04 + level * 0.3 + features.pulse * 0.08
    const { tangent, side, up, cross } = tmp

    ribbons.forEach((ribbon, i) => {
      const phase = i * 1.7
      const baseR = 1.1 + i * 0.22
      const c = ribbon.centers
      for (let s = 0; s < segments; s++) {
        const u = s / (segments - 1)
        const theta = u * Math.PI * 2 * 1.15 + t * 0.3 * (1 + i * 0.12) + phase
        const r = baseR + Math.sin(u * Math.PI * 3 + t * 0.7 + phase) * 0.35 * (0.4 + level)
        const envelope = Math.pow(Math.sin(Math.PI * u), 0.6)
        c[s * 3] = Math.cos(theta) * r
        c[s * 3 + 1] = Math.sin(u * Math.PI * 2 * freq + t * (1.1 + i * 0.2) + phase) * amp * envelope + (i - (ribbonCount - 1) / 2) * 0.28
        c[s * 3 + 2] = Math.sin(theta) * r
      }
      const pos = ribbon.geometry.attributes.position.array as Float32Array
      for (let s = 0; s < segments; s++) {
        const u = s / (segments - 1)
        const a = Math.max(0, s - 1)
        const b = Math.min(segments - 1, s + 1)
        tangent.set(c[b * 3] - c[a * 3], c[b * 3 + 1] - c[a * 3 + 1], c[b * 3 + 2] - c[a * 3 + 2]).normalize()
        cross.crossVectors(tangent, up).normalize()
        const twist = u * 4 + t * 0.9 + phase
        side.copy(cross).multiplyScalar(Math.cos(twist)).addScaledVector(up, Math.sin(twist))
        const w = width * Math.sin(Math.PI * u)
        pos[s * 6] = c[s * 3] + side.x * w
        pos[s * 6 + 1] = c[s * 3 + 1] + side.y * w
        pos[s * 6 + 2] = c[s * 3 + 2] + side.z * w
        pos[s * 6 + 3] = c[s * 3] - side.x * w
        pos[s * 6 + 4] = c[s * 3 + 1] - side.y * w
        pos[s * 6 + 5] = c[s * 3 + 2] - side.z * w
      }
      ribbon.geometry.attributes.position.needsUpdate = true
    })

    material.uniforms.uAlpha.value = 0.12 + features.activity * 0.35 + level * 0.55 + d.emphasis * 0.15
    material.uniforms.uBright.value = (1.1 + features.pulse * 0.6 + d.emphasis * 0.5) * d.brightness
    const glow = glowRef.current
    if (glow) {
      glow.scale.setScalar(3 + level * 3.5)
      ;(glow.material as THREE.SpriteMaterial).opacity = (0.08 + level * 0.45) * d.brightness
    }
  })

  return (
    <group>
      {ribbons.map((r, i) => (
        <mesh key={i} geometry={r.geometry} material={material} frustumCulled={false} />
      ))}
      <sprite ref={glowRef}>
        <spriteMaterial
          map={getGlowTexture()}
          color={palette.primary}
          transparent
          depthWrite={false}
          blending={THREE.AdditiveBlending}
          toneMapped={false}
        />
      </sprite>
    </group>
  )
}
