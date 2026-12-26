import { useFrame, useThree } from '@react-three/fiber'
import { useEffect, useMemo, useRef } from 'react'
import * as THREE from 'three'
import { hzToNote } from '../audio/analysis/dsp'
import { SPECTRUM_BANDS } from '../audio/types'
import { POINT_SPRITE_FRAG } from '../shaders/chunks'
import { colorUniform, createAdditiveMaterial } from '../shaders/materials'
import { budget, detailValue, useDisposable } from './shared'
import type { InstrumentVisualProps } from './types'

const crystalVertex = /* glsl */ `
varying vec3 vViewPos;
varying vec3 vColor;
void main() {
  vec4 p = vec4(position, 1.0);
  #ifdef USE_INSTANCING
    p = instanceMatrix * p;
  #endif
  #ifdef USE_INSTANCING_COLOR
    vColor = instanceColor;
  #else
    vColor = vec3(1.0);
  #endif
  vec4 mv = modelViewMatrix * p;
  vViewPos = mv.xyz;
  gl_Position = projectionMatrix * mv;
}
`

const crystalFragment = /* glsl */ `
varying vec3 vViewPos;
varying vec3 vColor;
void main() {
  vec3 n = normalize(cross(dFdx(vViewPos), dFdy(vViewPos)));
  vec3 v = normalize(-vViewPos);
  float facet = 0.35 + 0.65 * abs(dot(n, normalize(vec3(0.4, 0.8, 0.5))));
  float fres = pow(1.0 - abs(dot(n, v)), 2.0);
  vec3 col = vColor * facet + vColor * fres * 0.9 + vec3(fres * 0.12);
  gl_FragColor = vec4(col, 1.0);
}
`

const trailVertex = /* glsl */ `
uniform float uPixelRatio;
attribute float aLife;
varying float vLife;
void main() {
  vLife = aLife;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_PointSize = aLife > 0.0 ? (0.08 + aLife * 0.1) * uPixelRatio * (300.0 / -mv.z) : 0.0;
  gl_Position = projectionMatrix * mv;
}
`

const trailFragment = /* glsl */ `
uniform vec3 uGold;
uniform vec3 uWhite;
uniform float uBrightness;
varying float vLife;
${POINT_SPRITE_FRAG}
void main() {
  if (vLife <= 0.0) discard;
  float a = mu_sprite(gl_PointCoord) * vLife;
  gl_FragColor = vec4(mix(uGold, uWhite, vLife) * 1.4 * uBrightness * a, a);
}
`

/** Piano: floating crystals lit by note onsets, with sparkling trails and smooth decay. */
export function PianoCrystals({ features, palette, dynamics, density, detail }: InstrumentVisualProps) {
  const pixelRatio = useThree((s) => s.viewport.dpr)
  const count = detailValue(detail, { low: 8, medium: 12, high: 16 })
  const trailMax = budget(360, density, 60)
  const meshRef = useRef<THREE.InstancedMesh>(null)

  const geometry = useDisposable(useMemo(() => new THREE.OctahedronGeometry(0.3, 0), []))
  const material = useDisposable(
    useMemo(() => new THREE.ShaderMaterial({ vertexShader: crystalVertex, fragmentShader: crystalFragment }), []),
  )
  const trailGeometry = useDisposable(
    useMemo(() => {
      const g = new THREE.BufferGeometry()
      g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(trailMax * 3), 3).setUsage(THREE.DynamicDrawUsage))
      g.setAttribute('aLife', new THREE.BufferAttribute(new Float32Array(trailMax), 1).setUsage(THREE.DynamicDrawUsage))
      return g
    }, [trailMax]),
  )
  const trailMaterial = useDisposable(
    useMemo(
      () =>
        createAdditiveMaterial({
          vertexShader: trailVertex,
          fragmentShader: trailFragment,
          uniforms: {
            uPixelRatio: { value: 1 },
            uBrightness: { value: 1 },
            uGold: colorUniform('#fbbf24'),
            uWhite: colorUniform('#ffffff'),
          },
        }),
      [],
    ),
  )

  const state = useMemo(
    () => ({
      glow: new Float32Array(count),
      phase: Float32Array.from({ length: count }, () => Math.random() * Math.PI * 2),
      spin: Float32Array.from({ length: count }, () => 0.3 + Math.random() * 0.6),
      positions: new Float32Array(count * 3),
      trailVel: new Float32Array(trailMax * 3),
      trailLife: new Float32Array(trailMax),
      trailCursor: 0,
      emitAccumulator: new Float32Array(count),
      lastIndex: 0,
    }),
    [count, trailMax],
  )

  const colors = useMemo(
    () => [new THREE.Color(palette.primary), new THREE.Color(palette.secondary), new THREE.Color(palette.accent)],
    [palette],
  )
  const tmp = useMemo(
    () => ({ object: new THREE.Object3D(), color: new THREE.Color() }),
    [],
  )

  useEffect(() => {
    trailMaterial.uniforms.uGold.value.set(palette.secondary)
    trailMaterial.uniforms.uWhite.value.set(palette.primary)
  }, [palette, trailMaterial])

  // Instance colours must exist before the first render so the shader compiles with them.
  useEffect(() => {
    const mesh = meshRef.current
    if (!mesh) return
    for (let i = 0; i < count; i++) mesh.setColorAt(i, colors[i % 3])
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true
  }, [count, colors])

  const time = useRef(0)

  useFrame((_, dt) => {
    const mesh = meshRef.current
    if (!mesh) return
    const d = dynamics.current
    const step = Math.min(dt, 0.05)
    time.current += step * (0.5 + 0.5 * d.motion)
    const t = time.current

    if (features.onset) {
      let index: number
      if (features.pitchHz !== null) {
        // Same pitch class lights the same crystal (octave equivalence).
        const pc = ((hzToNote(features.pitchHz).midi % 12) + 12) % 12
        index = Math.round((pc / 12) * count) % count
      } else {
        let best = 0
        for (let b = 1; b < SPECTRUM_BANDS; b++) if (features.spectrum[b] > features.spectrum[best]) best = b
        index = Math.round((best / (SPECTRUM_BANDS - 1)) * (count - 1))
      }
      const s = 0.55 + features.onsetStrength * 0.45
      state.glow[index] = Math.max(state.glow[index], s)
      const third = (index + Math.round(count / 3)) % count
      state.glow[third] = Math.max(state.glow[third], s * 0.35)
      state.lastIndex = index
    }

    const decay = Math.exp(-step / 0.9)
    const sustain = features.level * 0.25
    for (let i = 0; i < count; i++) {
      state.glow[i] *= decay
      if (i === state.lastIndex) state.glow[i] = Math.max(state.glow[i], sustain)
    }

    const ringAngle = t * 0.15
    for (let i = 0; i < count; i++) {
      const a = (i / count) * Math.PI * 2 + ringAngle
      const radius = 1.9 + Math.sin(t * 0.4 + i) * 0.12
      const y = Math.sin(t * 0.6 + state.phase[i]) * 0.35 * d.motion + Math.sin(a * 2 + t * 0.3) * 0.25
      const g = state.glow[i]
      const o = tmp.object
      o.position.set(Math.cos(a) * radius, y, Math.sin(a) * radius)
      o.rotation.set(0.3 * Math.sin(t + i), t * state.spin[i], 0.2)
      const sc = 1 + g * 0.55 * d.motion + d.emphasis * 0.15
      o.scale.set(0.75 * sc, 2.1 * sc, 0.75 * sc)
      o.updateMatrix()
      mesh.setMatrixAt(i, o.matrix)
      state.positions[i * 3] = o.position.x
      state.positions[i * 3 + 1] = o.position.y
      state.positions[i * 3 + 2] = o.position.z
      tmp.color.copy(colors[i % 3]).multiplyScalar((0.22 + g * 3.2 + features.level * 0.25 + d.emphasis * 0.25) * d.brightness)
      mesh.setColorAt(i, tmp.color)
      state.emitAccumulator[i] += g * 26 * density * step
    }
    mesh.instanceMatrix.needsUpdate = true
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true

    const pos = trailGeometry.attributes.position.array as Float32Array
    const life = trailGeometry.attributes.aLife.array as Float32Array
    for (let i = 0; i < count; i++) {
      while (state.emitAccumulator[i] >= 1) {
        state.emitAccumulator[i] -= 1
        const k = state.trailCursor
        state.trailCursor = (state.trailCursor + 1) % trailMax
        pos[k * 3] = state.positions[i * 3] + (Math.random() - 0.5) * 0.2
        pos[k * 3 + 1] = state.positions[i * 3 + 1] + 0.4
        pos[k * 3 + 2] = state.positions[i * 3 + 2] + (Math.random() - 0.5) * 0.2
        state.trailVel[k * 3] = (Math.random() - 0.5) * 0.3
        state.trailVel[k * 3 + 1] = 0.5 + Math.random() * 0.6
        state.trailVel[k * 3 + 2] = (Math.random() - 0.5) * 0.3
        state.trailLife[k] = 1
      }
    }
    for (let k = 0; k < trailMax; k++) {
      if (state.trailLife[k] <= 0) {
        life[k] = 0
        continue
      }
      state.trailLife[k] -= step / 1.6
      pos[k * 3] += state.trailVel[k * 3] * step
      pos[k * 3 + 1] += state.trailVel[k * 3 + 1] * step
      pos[k * 3 + 2] += state.trailVel[k * 3 + 2] * step
      life[k] = Math.max(0, state.trailLife[k])
    }
    trailGeometry.attributes.position.needsUpdate = true
    trailGeometry.attributes.aLife.needsUpdate = true
    trailMaterial.uniforms.uPixelRatio.value = pixelRatio
    trailMaterial.uniforms.uBrightness.value = d.brightness
  })

  return (
    <group>
      <instancedMesh key={count} ref={meshRef} args={[geometry, material, count]} frustumCulled={false} />
      <points geometry={trailGeometry} material={trailMaterial} frustumCulled={false} />
    </group>
  )
}
