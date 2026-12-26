import { useFrame } from '@react-three/fiber'
import { useEffect, useMemo, useRef } from 'react'
import * as THREE from 'three'
import { analysisEngine } from '../app/controller'
import { NOISE_GLSL } from '../shaders/chunks'
import { useSettingsStore } from '../state/settingsStore'
import { useStemsStore } from '../state/stemsStore'
import { getGlowTexture, getRaysTexture } from '../utils/textures'
import { orbitRadiusFor } from './orbitLayout'
import { PRESETS } from './presets'

const coreVertex = /* glsl */ `
varying vec3 vPos;
varying vec3 vNormalV;
varying vec3 vViewDir;
void main() {
  vPos = position;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  vNormalV = normalize(normalMatrix * normal);
  vViewDir = normalize(-mv.xyz);
  gl_Position = projectionMatrix * mv;
}
`

const coreFragment = /* glsl */ `
uniform float uTime;
uniform float uIntensity;
uniform float uFlash;
uniform vec3 uColor;
varying vec3 vPos;
varying vec3 vNormalV;
varying vec3 vViewDir;
${NOISE_GLSL}
void main() {
  float plasma = mu_fbm(vPos * 2.2 + vec3(uTime * 0.3, -uTime * 0.2, uTime * 0.15));
  float fres = pow(1.0 - max(dot(normalize(vNormalV), normalize(vViewDir)), 0.0), 1.6);
  vec3 col = mix(uColor * 0.6, vec3(1.0), plasma * 0.6) * (0.7 + uIntensity * 1.6 + uFlash * 2.5);
  col += uColor * fres * (1.0 + uIntensity);
  gl_FragColor = vec4(col, 1.0);
}
`

/** The central anchor: a living star that reflects the intensity of the whole song. */
export function CentralCore() {
  const preset = useSettingsStore((s) => s.preset)
  const env = PRESETS[preset].environment
  const stemCount = useStemsStore((s) => s.stems.length)
  const coreRef = useRef<THREE.Mesh>(null)
  const raysRef = useRef<THREE.Sprite>(null)
  const glowRef = useRef<THREE.Sprite>(null)
  const waveRef = useRef<THREE.Mesh>(null)
  const orbitRef = useRef<THREE.LineLoop>(null)

  const material = useMemo(
    () =>
      new THREE.ShaderMaterial({
        vertexShader: coreVertex,
        fragmentShader: coreFragment,
        uniforms: {
          uTime: { value: 0 },
          uIntensity: { value: 0 },
          uFlash: { value: 0 },
          uColor: { value: new THREE.Color(env.coreColor) },
        },
      }),
    [],
  )
  useEffect(() => () => material.dispose(), [material])
  useEffect(() => {
    material.uniforms.uColor.value.set(env.coreColor)
  }, [env.coreColor, material])

  const orbitGeometry = useMemo(() => {
    const points: THREE.Vector3[] = []
    for (let i = 0; i < 160; i++) {
      const a = (i / 160) * Math.PI * 2
      points.push(new THREE.Vector3(Math.cos(a), 0, Math.sin(a)))
    }
    return new THREE.BufferGeometry().setFromPoints(points)
  }, [])
  useEffect(() => () => orbitGeometry.dispose(), [orbitGeometry])

  const wave = useRef({ age: 99 })
  const time = useRef(0)

  useFrame((_, dt) => {
    const g = analysisEngine.global
    const step = Math.min(dt, 0.1)
    time.current += step * (0.4 + g.intensity)
    if (g.climax) wave.current.age = 0
    wave.current.age += step
    const u = material.uniforms
    u.uTime.value = time.current
    u.uIntensity.value = g.intensity
    u.uFlash.value = g.climaxPulse
    const core = coreRef.current
    if (core) core.scale.setScalar(0.85 + g.intensity * 0.35 + g.climaxPulse * 0.4)
    const rays = raysRef.current
    if (rays) {
      rays.scale.setScalar(10 * (1 + g.intensity * 0.6 + g.climaxPulse * 0.8))
      const m = rays.material as THREE.SpriteMaterial
      m.rotation += step * 0.02
      m.opacity = 0.18 + g.intensity * 0.45 + g.climaxPulse * 0.4 - g.quiet * 0.08
    }
    const glow = glowRef.current
    if (glow) {
      glow.scale.setScalar(6 + g.intensity * 4)
      ;(glow.material as THREE.SpriteMaterial).opacity = 0.35 + g.intensity * 0.5
    }
    const w = waveRef.current
    if (w) {
      const k = wave.current.age / 2.4
      w.visible = k < 1
      if (k < 1) {
        w.scale.setScalar(1 + k * 26)
        ;(w.material as THREE.MeshBasicMaterial).opacity = (1 - k) * (1 - k) * 0.6
      }
    }
    const orbit = orbitRef.current
    if (orbit) {
      const r = Math.max(0.001, orbitRadiusFor(stemCount))
      orbit.scale.setScalar(r)
      orbit.visible = stemCount > 1
      ;(orbit.material as THREE.LineBasicMaterial).opacity = 0.06 + g.intensity * 0.12
    }
  })

  return (
    <group>
      <mesh ref={coreRef} material={material}>
        <sphereGeometry args={[0.9, 64, 48]} />
      </mesh>
      <sprite ref={glowRef}>
        <spriteMaterial
          map={getGlowTexture()}
          color={env.coreColor}
          transparent
          depthWrite={false}
          blending={THREE.AdditiveBlending}
          toneMapped={false}
        />
      </sprite>
      <sprite ref={raysRef}>
        <spriteMaterial
          map={getRaysTexture()}
          color={env.coreColor}
          transparent
          depthWrite={false}
          blending={THREE.AdditiveBlending}
          toneMapped={false}
        />
      </sprite>
      <mesh ref={waveRef} rotation={[-Math.PI / 2, 0, 0]} visible={false}>
        <ringGeometry args={[0.985, 1, 160]} />
        <meshBasicMaterial
          color={env.coreColor}
          transparent
          opacity={0}
          side={THREE.DoubleSide}
          depthWrite={false}
          blending={THREE.AdditiveBlending}
          toneMapped={false}
        />
      </mesh>
      <lineLoop ref={orbitRef} geometry={orbitGeometry}>
        <lineBasicMaterial
          color={env.coreColor}
          transparent
          opacity={0.08}
          depthWrite={false}
          blending={THREE.AdditiveBlending}
          toneMapped={false}
        />
      </lineLoop>
    </group>
  )
}
