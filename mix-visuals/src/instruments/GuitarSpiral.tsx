import { useFrame, useThree } from '@react-three/fiber'
import { useEffect, useMemo, useRef } from 'react'
import * as THREE from 'three'
import { POINT_SPRITE_FRAG } from '../shaders/chunks'
import { colorUniform, createAdditiveMaterial } from '../shaders/materials'
import { budget, useDisposable } from './shared'
import type { InstrumentVisualProps } from './types'

const STRANDS = 3

/** Shared spiral placement; `POINTS` switches on point sizing for the particle layer. */
function spiralVertex(points: boolean): string {
  return /* glsl */ `
uniform float uTime;
uniform float uLevel;
uniform float uPulse;
uniform float uWaves;
uniform float uMotion;
uniform float uRipple;
uniform float uPixelRatio;
attribute float aT;
attribute float aStrand;
attribute float aSeed;
varying float vT;
varying float vGlow;
void main() {
  float ang = aT * 3.2 * 6.2831 + uTime * 0.9 + aStrand * 2.0944;
  float expand = 1.0 + uLevel * 0.75 * uMotion;
  float wave = sin(aT * uWaves * 6.2831 - uTime * 3.0) * (0.1 + uLevel * 0.35) * uMotion;
  float ripple = exp(-pow((aT - uRipple) * 6.0, 2.0)) * uPulse * 0.6 * uMotion;
  float r = (0.35 + aT * 1.55) * expand + wave + ripple;
  vec3 p = vec3(cos(ang) * r, (aT - 0.5) * 3.6, sin(ang) * r);
  ${points ? 'p += (vec3(fract(aSeed * 13.1), fract(aSeed * 7.7), fract(aSeed * 3.3)) - 0.5) * 0.14 * (1.0 + uLevel);' : ''}
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  vT = aT;
  vGlow = 0.35 + uLevel * 1.4 + ripple * 2.5;
  ${points ? 'gl_PointSize = (1.5 + 3.5 * fract(aSeed * 91.7)) * (0.6 + uLevel) * uPixelRatio * (14.0 / -mv.z);' : ''}
  gl_Position = projectionMatrix * mv;
}
`
}

function spiralFragment(points: boolean): string {
  return /* glsl */ `
uniform vec3 uA;
uniform vec3 uB;
uniform vec3 uAccent;
uniform float uBrightness;
varying float vT;
varying float vGlow;
${POINT_SPRITE_FRAG}
void main() {
  float a = ${points ? 'mu_sprite(gl_PointCoord)' : '0.55'};
  vec3 col = mix(uA, uB, vT) * vGlow + uAccent * max(0.0, vGlow - 1.2) * 0.5;
  gl_FragColor = vec4(col * uBrightness * a, a);
}
`
}

function makeUniforms() {
  return {
    uTime: { value: 0 },
    uLevel: { value: 0 },
    uPulse: { value: 0 },
    uWaves: { value: 4 },
    uMotion: { value: 1 },
    uRipple: { value: -1 },
    uPixelRatio: { value: 1 },
    uBrightness: { value: 1 },
    uA: colorUniform('#22c55e'),
    uB: colorUniform('#2dd4bf'),
    uAccent: colorUniform('#a7f3d0'),
  }
}

/** Guitar: spiralling luminous strands with harmonic waves and amplitude-driven expansion. */
export function GuitarSpiral({ features, palette, dynamics, density }: InstrumentVisualProps) {
  const pixelRatio = useThree((s) => s.viewport.dpr)
  const count = budget(2600, density, 300)

  const pointsGeometry = useDisposable(
    useMemo(() => {
      const g = new THREE.BufferGeometry()
      const t = new Float32Array(count)
      const strand = new Float32Array(count)
      const seed = new Float32Array(count)
      for (let i = 0; i < count; i++) {
        t[i] = Math.random()
        strand[i] = i % STRANDS
        seed[i] = Math.random()
      }
      g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(count * 3), 3))
      g.setAttribute('aT', new THREE.BufferAttribute(t, 1))
      g.setAttribute('aStrand', new THREE.BufferAttribute(strand, 1))
      g.setAttribute('aSeed', new THREE.BufferAttribute(seed, 1))
      return g
    }, [count]),
  )

  const lineGeometry = useDisposable(
    useMemo(() => {
      const perStrand = 220
      const g = new THREE.BufferGeometry()
      const n = perStrand * STRANDS
      const t = new Float32Array(n)
      const strand = new Float32Array(n)
      const index: number[] = []
      for (let s = 0; s < STRANDS; s++) {
        for (let i = 0; i < perStrand; i++) {
          t[s * perStrand + i] = i / (perStrand - 1)
          strand[s * perStrand + i] = s
          if (i < perStrand - 1) index.push(s * perStrand + i, s * perStrand + i + 1)
        }
      }
      g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 3), 3))
      g.setAttribute('aT', new THREE.BufferAttribute(t, 1))
      g.setAttribute('aStrand', new THREE.BufferAttribute(strand, 1))
      g.setAttribute('aSeed', new THREE.BufferAttribute(new Float32Array(n), 1))
      g.setIndex(index)
      return g
    }, []),
  )

  const pointsMaterial = useDisposable(
    useMemo(
      () => createAdditiveMaterial({ vertexShader: spiralVertex(true), fragmentShader: spiralFragment(true), uniforms: makeUniforms() }),
      [],
    ),
  )
  const lineMaterial = useDisposable(
    useMemo(
      () => createAdditiveMaterial({ vertexShader: spiralVertex(false), fragmentShader: spiralFragment(false), uniforms: makeUniforms() }),
      [],
    ),
  )

  useEffect(() => {
    for (const m of [pointsMaterial, lineMaterial]) {
      m.uniforms.uA.value.set(palette.primary)
      m.uniforms.uB.value.set(palette.secondary)
      m.uniforms.uAccent.value.set(palette.accent)
    }
  }, [palette, pointsMaterial, lineMaterial])

  const sim = useRef({ time: 0, ripple: -1, waves: 4 })
  const groupRef = useRef<THREE.Group>(null)

  useFrame((_, dt) => {
    const d = dynamics.current
    const s = sim.current
    const step = Math.min(dt, 0.05)
    s.time += step * (0.5 + features.level * 0.8 * d.motion)
    if (features.onset) s.ripple = 0
    if (s.ripple >= 0) s.ripple += step / 0.6
    if (s.ripple > 1.3) s.ripple = -1
    const targetWaves = 3 + Math.round(features.pitchNorm * 5)
    s.waves += (targetWaves - s.waves) * Math.min(1, step * 3)
    for (const m of [pointsMaterial, lineMaterial]) {
      const u = m.uniforms
      u.uTime.value = s.time
      u.uLevel.value = features.level
      u.uPulse.value = features.pulse
      u.uWaves.value = s.waves
      u.uMotion.value = d.motion
      u.uRipple.value = s.ripple
      u.uPixelRatio.value = pixelRatio
      u.uBrightness.value = d.brightness * (1 + d.emphasis * 0.6)
    }
    if (groupRef.current) groupRef.current.rotation.z = Math.sin(s.time * 0.2) * 0.15
  })

  return (
    <group ref={groupRef}>
      <points geometry={pointsGeometry} material={pointsMaterial} frustumCulled={false} />
      <lineSegments geometry={lineGeometry} material={lineMaterial} frustumCulled={false} />
    </group>
  )
}
