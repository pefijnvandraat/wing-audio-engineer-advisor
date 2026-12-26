import { useFrame, useThree } from '@react-three/fiber'
import { useEffect, useMemo, useRef } from 'react'
import * as THREE from 'three'
import { NOISE_GLSL, POINT_SPRITE_FRAG } from '../shaders/chunks'
import { colorUniform, createAdditiveMaterial } from '../shaders/materials'
import { getGlowTexture } from '../utils/textures'
import { budget, detailValue, useDisposable } from './shared'
import type { InstrumentVisualProps } from './types'

const sphereVertex = /* glsl */ `
uniform float uTime;
uniform float uLow;
uniform float uPulse;
uniform float uMotion;
varying vec3 vNormalV;
varying vec3 vViewDir;
varying float vNoise;
${NOISE_GLSL}
void main() {
  float n = mu_fbm(normal * 1.7 + vec3(0.0, uTime * 0.22, uTime * 0.13));
  float ripple = sin(normalize(position).y * 9.0 - uTime * 6.0) * uPulse;
  float disp = (0.05 + uLow * 0.42 * uMotion) * (n - 0.35) + ripple * 0.1 * uMotion;
  vec3 p = position + normal * disp;
  vNoise = n;
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  vNormalV = normalize(normalMatrix * normal);
  vViewDir = normalize(-mv.xyz);
  gl_Position = projectionMatrix * mv;
}
`

const sphereFragment = /* glsl */ `
uniform vec3 uColorA;
uniform vec3 uColorB;
uniform vec3 uAccent;
uniform float uLevel;
uniform float uLow;
uniform float uPulse;
uniform float uBrightness;
uniform float uEmphasis;
varying vec3 vNormalV;
varying vec3 vViewDir;
varying float vNoise;
void main() {
  float fres = pow(1.0 - max(dot(normalize(vNormalV), normalize(vViewDir)), 0.0), 2.2);
  vec3 base = mix(uColorA, uColorB, smoothstep(0.25, 0.75, vNoise));
  float energy = 0.22 + uLevel * 0.55 + uPulse * 0.3;
  vec3 col = base * energy + uAccent * fres * (0.4 + uLow * 1.5 + uEmphasis * 1.0);
  col += vec3(pow(fres, 6.0) * uEmphasis * 0.6);
  gl_FragColor = vec4(col * uBrightness, 1.0);
}
`

const ringVertex = /* glsl */ `
uniform float uTime;
uniform float uLow;
uniform float uLevel;
uniform float uMotion;
uniform float uPixelRatio;
attribute float aAngle;
attribute float aRadius;
attribute float aSeed;
varying float vSeed;
void main() {
  float angle = aAngle + uTime * (0.25 + aSeed * 0.35);
  float r = aRadius * (1.0 + uLow * 0.55 * uMotion);
  float y = sin(angle * 3.0 + aSeed * 6.2831) * 0.12 * (1.0 + uLevel * 2.5 * uMotion);
  vec4 mv = modelViewMatrix * vec4(cos(angle) * r, y, sin(angle) * r, 1.0);
  vSeed = aSeed;
  gl_PointSize = (1.5 + aSeed * 3.0) * (0.6 + uLevel) * uPixelRatio * (16.0 / -mv.z);
  gl_Position = projectionMatrix * mv;
}
`

const ringFragment = /* glsl */ `
uniform vec3 uColorA;
uniform vec3 uColorB;
uniform float uBrightness;
uniform float uLevel;
varying float vSeed;
${POINT_SPRITE_FRAG}
void main() {
  float a = mu_sprite(gl_PointCoord);
  vec3 col = mix(uColorA, uColorB, vSeed) * (0.5 + uLevel * 1.5);
  gl_FragColor = vec4(col * uBrightness * a, a);
}
`

/** Bass: a large glowing energy sphere that breathes with low-frequency energy. */
export function BassSphere({ features, palette, dynamics, density, detail }: InstrumentVisualProps) {
  const pixelRatio = useThree((s) => s.viewport.dpr)
  const meshRef = useRef<THREE.Mesh>(null)
  const glowRef = useRef<THREE.Sprite>(null)

  const sphereGeometry = useDisposable(
    useMemo(() => new THREE.IcosahedronGeometry(1.3, detailValue(detail, { low: 10, medium: 20, high: 32 })), [detail]),
  )
  const sphereMaterial = useDisposable(
    useMemo(
      () =>
        new THREE.ShaderMaterial({
          vertexShader: sphereVertex,
          fragmentShader: sphereFragment,
          uniforms: {
            uTime: { value: 0 },
            uLow: { value: 0 },
            uLevel: { value: 0 },
            uPulse: { value: 0 },
            uMotion: { value: 1 },
            uBrightness: { value: 1 },
            uEmphasis: { value: 0 },
            uColorA: colorUniform('#1d4ed8'),
            uColorB: colorUniform('#7e22ce'),
            uAccent: colorUniform('#60a5fa'),
          },
        }),
      [],
    ),
  )

  const count = budget(500, density)
  const ringGeometry = useDisposable(
    useMemo(() => {
      const g = new THREE.BufferGeometry()
      const angle = new Float32Array(count)
      const radius = new Float32Array(count)
      const seed = new Float32Array(count)
      for (let i = 0; i < count; i++) {
        angle[i] = Math.random() * Math.PI * 2
        radius[i] = 1.9 + Math.random() * 0.8
        seed[i] = Math.random()
      }
      g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(count * 3), 3))
      g.setAttribute('aAngle', new THREE.BufferAttribute(angle, 1))
      g.setAttribute('aRadius', new THREE.BufferAttribute(radius, 1))
      g.setAttribute('aSeed', new THREE.BufferAttribute(seed, 1))
      return g
    }, [count]),
  )
  const ringMaterial = useDisposable(
    useMemo(
      () =>
        createAdditiveMaterial({
          vertexShader: ringVertex,
          fragmentShader: ringFragment,
          uniforms: {
            uTime: { value: 0 },
            uLow: { value: 0 },
            uLevel: { value: 0 },
            uMotion: { value: 1 },
            uPixelRatio: { value: 1 },
            uBrightness: { value: 1 },
            uColorA: colorUniform('#60a5fa'),
            uColorB: colorUniform('#7e22ce'),
          },
        }),
      [],
    ),
  )

  useEffect(() => {
    sphereMaterial.uniforms.uColorA.value.set(palette.primary)
    sphereMaterial.uniforms.uColorB.value.set(palette.secondary)
    sphereMaterial.uniforms.uAccent.value.set(palette.accent)
    ringMaterial.uniforms.uColorA.value.set(palette.accent)
    ringMaterial.uniforms.uColorB.value.set(palette.secondary)
  }, [palette, sphereMaterial, ringMaterial])

  const time = useRef(0)
  useFrame((_, dt) => {
    const d = dynamics.current
    time.current += dt * (0.6 + features.level * 0.8 * d.motion)
    const t = time.current
    for (const m of [sphereMaterial, ringMaterial]) {
      m.uniforms.uTime.value = t
      m.uniforms.uLow.value = features.low
      m.uniforms.uLevel.value = features.level
      m.uniforms.uMotion.value = d.motion
      m.uniforms.uBrightness.value = d.brightness
    }
    sphereMaterial.uniforms.uPulse.value = features.pulse
    sphereMaterial.uniforms.uEmphasis.value = d.emphasis
    ringMaterial.uniforms.uPixelRatio.value = pixelRatio
    const breathe = 1 + (features.level * 0.26 + features.pulse * 0.08) * d.motion
    meshRef.current?.scale.setScalar(breathe)
    if (meshRef.current) meshRef.current.rotation.y += dt * 0.1
    const glow = glowRef.current
    if (glow) {
      glow.scale.setScalar(5.2 * breathe)
      ;(glow.material as THREE.SpriteMaterial).opacity = (0.14 + features.low * 0.38 + d.emphasis * 0.2) * d.brightness
    }
  })

  return (
    <group>
      <mesh ref={meshRef} geometry={sphereGeometry} material={sphereMaterial} />
      <points geometry={ringGeometry} material={ringMaterial} frustumCulled={false} />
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
