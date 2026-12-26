import { useFrame } from '@react-three/fiber'
import { useEffect, useMemo, useRef } from 'react'
import * as THREE from 'three'
import { colorUniform, createAdditiveMaterial } from '../shaders/materials'
import { getGlowTexture } from '../utils/textures'
import { detailValue, useDisposable } from './shared'
import type { InstrumentVisualProps } from './types'

const POINTS_PER_FILAMENT = 120

const filamentVertex = /* glsl */ `
uniform float uTime;
uniform float uLevel;
uniform float uMotion;
attribute float aU;
attribute float aF;
varying float vU;
varying float vF;
void main() {
  float amp = 0.25 + uLevel * 1.1 * uMotion;
  float spread = 1.1 + uLevel * 1.5 * uMotion;
  float y = sin(aU * 6.2831 + uTime * 0.6 + aF * 2.5) * amp * 0.7
          + sin(aU * 14.0 - uTime * 0.9 + aF * 7.0) * amp * 0.16
          + (aF - 0.5) * spread;
  float z = cos(aU * 6.2831 + uTime * 0.35 + aF * 4.0) * 0.55 * (0.6 + uLevel);
  float bend = (aU - 0.5) * 1.4;
  float R = 3.2;
  vec3 p = vec3(sin(bend) * R, y, cos(bend) * R - R + z);
  vU = aU;
  vF = aF;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
}
`

const filamentFragment = /* glsl */ `
uniform vec3 uA;
uniform vec3 uB;
uniform vec3 uAccent;
uniform float uLevel;
uniform float uPulse;
uniform float uBrightness;
varying float vU;
varying float vF;
void main() {
  float a = sin(3.14159 * vU) * 0.75;
  vec3 col = mix(uA, uB, vF) * (0.35 + uLevel * 1.7 + uPulse * 0.4) + uAccent * pow(sin(3.14159 * vU), 8.0) * uLevel;
  gl_FragColor = vec4(col * uBrightness * a, a);
}
`

/** Strings: layered, elegantly flowing light filaments that open up with intensity. */
export function StringsFilaments({ features, palette, dynamics, detail }: InstrumentVisualProps) {
  const filaments = detailValue(detail, { low: 10, medium: 18, high: 28 })
  const glowRef = useRef<THREE.Sprite>(null)

  const geometry = useDisposable(
    useMemo(() => {
      const n = filaments * POINTS_PER_FILAMENT
      const g = new THREE.BufferGeometry()
      const u = new Float32Array(n)
      const f = new Float32Array(n)
      const index: number[] = []
      for (let j = 0; j < filaments; j++) {
        for (let i = 0; i < POINTS_PER_FILAMENT; i++) {
          const k = j * POINTS_PER_FILAMENT + i
          u[k] = i / (POINTS_PER_FILAMENT - 1)
          f[k] = filaments > 1 ? j / (filaments - 1) : 0.5
          if (i < POINTS_PER_FILAMENT - 1) index.push(k, k + 1)
        }
      }
      g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 3), 3))
      g.setAttribute('aU', new THREE.BufferAttribute(u, 1))
      g.setAttribute('aF', new THREE.BufferAttribute(f, 1))
      g.setIndex(index)
      return g
    }, [filaments]),
  )

  const material = useDisposable(
    useMemo(
      () =>
        createAdditiveMaterial({
          vertexShader: filamentVertex,
          fragmentShader: filamentFragment,
          uniforms: {
            uTime: { value: 0 },
            uLevel: { value: 0 },
            uMotion: { value: 1 },
            uPulse: { value: 0 },
            uBrightness: { value: 1 },
            uA: colorUniform('#f59e0b'),
            uB: colorUniform('#fbbf24'),
            uAccent: colorUniform('#fde68a'),
          },
        }),
      [],
    ),
  )

  useEffect(() => {
    material.uniforms.uA.value.set(palette.primary)
    material.uniforms.uB.value.set(palette.secondary)
    material.uniforms.uAccent.value.set(palette.accent)
  }, [palette, material])

  const time = useRef(0)
  useFrame((_, dt) => {
    const d = dynamics.current
    time.current += Math.min(dt, 0.05) * (0.5 + features.level * 0.7 * d.motion)
    const u = material.uniforms
    u.uTime.value = time.current
    u.uLevel.value = features.level
    u.uMotion.value = d.motion
    u.uPulse.value = features.pulse
    u.uBrightness.value = d.brightness * (1 + d.emphasis * 0.6)
    const glow = glowRef.current
    if (glow) {
      glow.scale.set(7 + features.level * 4, 4 + features.level * 3, 1)
      ;(glow.material as THREE.SpriteMaterial).opacity = (0.06 + features.level * 0.3) * d.brightness
    }
  })

  return (
    <group>
      <lineSegments geometry={geometry} material={material} frustumCulled={false} />
      <sprite ref={glowRef} position={[0, 0, -0.5]}>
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
