import { useFrame, useThree } from '@react-three/fiber'
import { useEffect, useMemo, useRef } from 'react'
import * as THREE from 'three'
import { POINT_SPRITE_FRAG } from '../shaders/chunks'
import { colorUniform, createAdditiveMaterial } from '../shaders/materials'
import { getGlowTexture } from '../utils/textures'
import { budget, useDisposable } from './shared'
import type { InstrumentVisualProps } from './types'

const nebulaVertex = /* glsl */ `
uniform float uTime;
uniform float uMid;
uniform float uHigh;
uniform float uLevel;
uniform float uMotion;
uniform float uPixelRatio;
attribute float aR;
attribute float aA;
attribute float aH;
attribute float aSeed;
varying float vR;
varying float vTwinkle;
void main() {
  float spin = uTime * (0.2 + (1.0 - aR) * 0.55);
  float angle = aA + aR * 4.2 + spin;
  float r = (0.25 + aR * 2.4) * (1.0 + uMid * 0.4 * uMotion);
  float y = aH * (0.25 + uHigh * 0.9 * uMotion) * (1.0 - aR * 0.5);
  vec4 mv = modelViewMatrix * vec4(cos(angle) * r, y, sin(angle) * r, 1.0);
  vR = aR;
  vTwinkle = 0.6 + 0.4 * sin(uTime * (2.0 + aSeed * 5.0) + aSeed * 40.0);
  gl_PointSize = (1.0 + aSeed * 2.5) * (0.6 + uLevel * 0.9) * uPixelRatio * (18.0 / -mv.z);
  gl_Position = projectionMatrix * mv;
}
`

const nebulaFragment = /* glsl */ `
uniform vec3 uA;
uniform vec3 uB;
uniform vec3 uAccent;
uniform float uHigh;
uniform float uLevel;
uniform float uBrightness;
varying float vR;
varying float vTwinkle;
${POINT_SPRITE_FRAG}
void main() {
  float a = mu_sprite(gl_PointCoord) * (0.35 + uLevel * 0.8);
  vec3 col = mix(uA, uB, vR) * (0.6 + uLevel * 1.2) + uAccent * uHigh * vTwinkle * 0.8;
  gl_FragColor = vec4(col * uBrightness * a, a);
}
`

/** Other instruments: a slowly swirling nebula disk driven by mid and high energy. */
export function OtherNebula({ features, palette, dynamics, density }: InstrumentVisualProps) {
  const pixelRatio = useThree((s) => s.viewport.dpr)
  const count = budget(2400, density, 300)
  const glowRef = useRef<THREE.Sprite>(null)

  const geometry = useDisposable(
    useMemo(() => {
      const g = new THREE.BufferGeometry()
      const r = new Float32Array(count)
      const a = new Float32Array(count)
      const h = new Float32Array(count)
      const seed = new Float32Array(count)
      for (let i = 0; i < count; i++) {
        r[i] = Math.sqrt(Math.random())
        a[i] = (i % 2) * Math.PI + (Math.random() - 0.5) * 1.2
        h[i] = (Math.random() - 0.5) * 2
        seed[i] = Math.random()
      }
      g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(count * 3), 3))
      g.setAttribute('aR', new THREE.BufferAttribute(r, 1))
      g.setAttribute('aA', new THREE.BufferAttribute(a, 1))
      g.setAttribute('aH', new THREE.BufferAttribute(h, 1))
      g.setAttribute('aSeed', new THREE.BufferAttribute(seed, 1))
      return g
    }, [count]),
  )

  const material = useDisposable(
    useMemo(
      () =>
        createAdditiveMaterial({
          vertexShader: nebulaVertex,
          fragmentShader: nebulaFragment,
          uniforms: {
            uTime: { value: 0 },
            uMid: { value: 0 },
            uHigh: { value: 0 },
            uLevel: { value: 0 },
            uMotion: { value: 1 },
            uPixelRatio: { value: 1 },
            uBrightness: { value: 1 },
            uA: colorUniform('#f472b6'),
            uB: colorUniform('#6366f1'),
            uAccent: colorUniform('#fbcfe8'),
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
    time.current += Math.min(dt, 0.05) * (0.4 + features.level * 0.9 * d.motion)
    const u = material.uniforms
    u.uTime.value = time.current
    u.uMid.value = features.mid
    u.uHigh.value = features.high
    u.uLevel.value = features.level
    u.uMotion.value = d.motion
    u.uPixelRatio.value = pixelRatio
    u.uBrightness.value = d.brightness * (1 + d.emphasis * 0.6)
    const glow = glowRef.current
    if (glow) {
      glow.scale.setScalar(3.5 + features.level * 3)
      ;(glow.material as THREE.SpriteMaterial).opacity = (0.12 + features.level * 0.4) * d.brightness
    }
  })

  return (
    <group rotation={[0.45, 0, 0.15]}>
      <points geometry={geometry} material={material} frustumCulled={false} />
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
