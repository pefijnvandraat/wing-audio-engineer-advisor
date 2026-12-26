import { useFrame, useThree } from '@react-three/fiber'
import { useEffect, useMemo, useRef } from 'react'
import * as THREE from 'three'
import { analysisEngine } from '../app/controller'
import { NOISE_GLSL, POINT_SPRITE_FRAG } from '../shaders/chunks'
import { colorUniform, createAdditiveMaterial } from '../shaders/materials'
import { useSettingsStore } from '../state/settingsStore'
import { useUiStore } from '../state/uiStore'
import { PRESETS, type EnvironmentStyle } from './presets'

const skyVertex = /* glsl */ `
varying vec3 vDir;
void main() {
  vDir = normalize(position);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`

const skyFragment = /* glsl */ `
uniform vec3 uTop;
uniform vec3 uBottom;
uniform vec3 uNebulaA;
uniform vec3 uNebulaB;
uniform float uIntensity;
uniform float uTime;
varying vec3 vDir;
${NOISE_GLSL}
void main() {
  vec3 dir = normalize(vDir);
  float t = smoothstep(-0.6, 0.9, dir.y);
  vec3 col = mix(uBottom, uTop, t);
  float n1 = mu_fbm(dir * 2.6 + vec3(uTime * 0.01, 0.0, 0.0));
  float n2 = mu_fbm(dir * 4.4 + vec3(7.0, uTime * 0.008, 3.0));
  col += uNebulaA * smoothstep(0.45, 0.85, n1) * (0.22 + uIntensity * 0.18);
  col += uNebulaB * smoothstep(0.5, 0.9, n2) * (0.16 + uIntensity * 0.12);
  gl_FragColor = vec4(col, 1.0);
}
`

function SkyDome({ env }: { env: EnvironmentStyle }) {
  const material = useMemo(
    () =>
      new THREE.ShaderMaterial({
        vertexShader: skyVertex,
        fragmentShader: skyFragment,
        side: THREE.BackSide,
        depthWrite: false,
        uniforms: {
          uTop: colorUniform(env.skyTop),
          uBottom: colorUniform(env.skyBottom),
          uNebulaA: colorUniform(env.nebulaA),
          uNebulaB: colorUniform(env.nebulaB),
          uIntensity: { value: 0 },
          uTime: { value: 0 },
        },
      }),
    [],
  )
  useEffect(() => () => material.dispose(), [material])
  useEffect(() => {
    const u = material.uniforms
    u.uTop.value.set(env.skyTop)
    u.uBottom.value.set(env.skyBottom)
    u.uNebulaA.value.set(env.nebulaA)
    u.uNebulaB.value.set(env.nebulaB)
  }, [env, material])
  useFrame((state) => {
    material.uniforms.uTime.value = state.clock.elapsedTime
    material.uniforms.uIntensity.value = analysisEngine.global.intensity
  })
  return (
    <mesh material={material} renderOrder={-10} frustumCulled={false}>
      <sphereGeometry args={[400, 48, 24]} />
    </mesh>
  )
}

const starVertex = /* glsl */ `
uniform float uTime;
uniform float uIntensity;
uniform float uPixelRatio;
attribute float aSize;
attribute float aSeed;
varying float vTwinkle;
void main() {
  vTwinkle = 0.55 + 0.45 * sin(uTime * (0.8 + aSeed * 3.0) + aSeed * 40.0);
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_PointSize = aSize * uPixelRatio * (1.0 + uIntensity * 0.35);
  gl_Position = projectionMatrix * mv;
}
`

const starFragment = /* glsl */ `
uniform vec3 uColor;
uniform float uIntensity;
uniform float uQuiet;
varying float vTwinkle;
${POINT_SPRITE_FRAG}
void main() {
  float a = mu_sprite(gl_PointCoord) * vTwinkle * (0.55 + uIntensity * 0.7) * (1.0 - uQuiet * 0.35);
  gl_FragColor = vec4(uColor * a, a);
}
`

function Starfield({ env, count }: { env: EnvironmentStyle; count: number }) {
  const pixelRatio = useThree((s) => s.viewport.dpr)
  const groupRef = useRef<THREE.Group>(null)
  const geometry = useMemo(() => {
    const g = new THREE.BufferGeometry()
    const pos = new Float32Array(count * 3)
    const size = new Float32Array(count)
    const seed = new Float32Array(count)
    for (let i = 0; i < count; i++) {
      const u = Math.random() * 2 - 1
      const phi = Math.random() * Math.PI * 2
      const s = Math.sqrt(1 - u * u)
      const r = 80 + Math.random() * 220
      pos[i * 3] = s * Math.cos(phi) * r
      pos[i * 3 + 1] = u * r
      pos[i * 3 + 2] = s * Math.sin(phi) * r
      size[i] = 0.8 + Math.pow(Math.random(), 4) * 3.2
      seed[i] = Math.random()
    }
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3))
    g.setAttribute('aSize', new THREE.BufferAttribute(size, 1))
    g.setAttribute('aSeed', new THREE.BufferAttribute(seed, 1))
    return g
  }, [count])
  useEffect(() => () => geometry.dispose(), [geometry])
  const material = useMemo(
    () =>
      createAdditiveMaterial({
        vertexShader: starVertex,
        fragmentShader: starFragment,
        uniforms: {
          uTime: { value: 0 },
          uIntensity: { value: 0 },
          uQuiet: { value: 1 },
          uPixelRatio: { value: 1 },
          uColor: colorUniform(env.starColor),
        },
      }),
    [],
  )
  useEffect(() => () => material.dispose(), [material])
  useEffect(() => {
    material.uniforms.uColor.value.set(env.starColor)
  }, [env.starColor, material])
  useFrame((state, dt) => {
    const g = analysisEngine.global
    const u = material.uniforms
    u.uTime.value = state.clock.elapsedTime
    u.uIntensity.value = g.intensity
    u.uQuiet.value = g.quiet
    u.uPixelRatio.value = pixelRatio
    if (groupRef.current) groupRef.current.rotation.y += Math.min(dt, 0.1) * 0.004 * (1 + g.crescendo * 5)
  })
  return (
    <group ref={groupRef}>
      <points geometry={geometry} material={material} frustumCulled={false} />
    </group>
  )
}

const dustVertex = /* glsl */ `
uniform float uTime;
uniform float uPixelRatio;
attribute float aSeed;
varying float vSeed;
void main() {
  vec3 p = position;
  p.x += sin(uTime * 0.05 + aSeed * 30.0) * 2.0;
  p.y += sin(uTime * 0.07 + aSeed * 17.0) * 1.5;
  p.z += cos(uTime * 0.04 + aSeed * 11.0) * 2.0;
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  vSeed = aSeed;
  gl_PointSize = (0.6 + aSeed * 1.4) * uPixelRatio * (40.0 / -mv.z);
  gl_Position = projectionMatrix * mv;
}
`

const dustFragment = /* glsl */ `
uniform vec3 uColor;
uniform float uIntensity;
varying float vSeed;
${POINT_SPRITE_FRAG}
void main() {
  float a = mu_sprite(gl_PointCoord) * (0.08 + uIntensity * 0.18) * (0.5 + vSeed * 0.5);
  gl_FragColor = vec4(uColor * a, a);
}
`

/** Nearby drifting dust adds depth and parallax (an atmospheric, volumetric feel). */
function Dust({ env, count }: { env: EnvironmentStyle; count: number }) {
  const pixelRatio = useThree((s) => s.viewport.dpr)
  const geometry = useMemo(() => {
    const g = new THREE.BufferGeometry()
    const pos = new Float32Array(count * 3)
    const seed = new Float32Array(count)
    for (let i = 0; i < count; i++) {
      pos[i * 3] = (Math.random() - 0.5) * 70
      pos[i * 3 + 1] = (Math.random() - 0.5) * 30
      pos[i * 3 + 2] = (Math.random() - 0.5) * 70
      seed[i] = Math.random()
    }
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3))
    g.setAttribute('aSeed', new THREE.BufferAttribute(seed, 1))
    return g
  }, [count])
  useEffect(() => () => geometry.dispose(), [geometry])
  const material = useMemo(
    () =>
      createAdditiveMaterial({
        vertexShader: dustVertex,
        fragmentShader: dustFragment,
        uniforms: {
          uTime: { value: 0 },
          uIntensity: { value: 0 },
          uPixelRatio: { value: 1 },
          uColor: colorUniform(env.nebulaB),
        },
      }),
    [],
  )
  useEffect(() => () => material.dispose(), [material])
  useEffect(() => {
    material.uniforms.uColor.value.set(env.nebulaB).lerp(new THREE.Color('#ffffff'), 0.4)
  }, [env.nebulaB, material])
  useFrame((state) => {
    material.uniforms.uTime.value = state.clock.elapsedTime
    material.uniforms.uIntensity.value = analysisEngine.global.intensity
    material.uniforms.uPixelRatio.value = pixelRatio
  })
  return <points geometry={geometry} material={material} frustumCulled={false} />
}

const gridVertex = /* glsl */ `
varying vec3 vWorld;
void main() {
  vec4 w = modelMatrix * vec4(position, 1.0);
  vWorld = w.xyz;
  gl_Position = projectionMatrix * viewMatrix * w;
}
`

const gridFragment = /* glsl */ `
uniform vec3 uColor;
uniform float uTime;
uniform float uIntensity;
varying vec3 vWorld;
void main() {
  vec2 coord = vWorld.xz / 2.5 + vec2(0.0, uTime * 0.6);
  vec2 grid = abs(fract(coord - 0.5) - 0.5) / fwidth(coord);
  float line = 1.0 - min(min(grid.x, grid.y), 1.0);
  float fade = 1.0 - smoothstep(12.0, 75.0, length(vWorld.xz));
  float a = line * fade * (0.16 + uIntensity * 0.5);
  gl_FragColor = vec4(uColor * a * 1.3, a);
}
`

function NeonGrid({ env }: { env: EnvironmentStyle }) {
  const material = useMemo(
    () =>
      createAdditiveMaterial({
        vertexShader: gridVertex,
        fragmentShader: gridFragment,
        side: THREE.DoubleSide,
        uniforms: { uColor: colorUniform(env.gridColor), uTime: { value: 0 }, uIntensity: { value: 0 } },
      }),
    [],
  )
  useEffect(() => () => material.dispose(), [material])
  useEffect(() => {
    material.uniforms.uColor.value.set(env.gridColor)
  }, [env.gridColor, material])
  const t = useRef(0)
  useFrame((_, dt) => {
    const g = analysisEngine.global
    t.current += Math.min(dt, 0.1) * (0.3 + g.intensity * 1.5)
    material.uniforms.uTime.value = t.current
    material.uniforms.uIntensity.value = g.intensity
  })
  return (
    <mesh material={material} rotation={[-Math.PI / 2, 0, 0]} position={[0, -7, 0]} frustumCulled={false}>
      <planeGeometry args={[220, 220, 1, 1]} />
    </mesh>
  )
}

const shardVertex = /* glsl */ `
varying vec3 vViewPos;
void main() {
  vec4 p = vec4(position, 1.0);
  #ifdef USE_INSTANCING
    p = instanceMatrix * p;
  #endif
  vec4 mv = modelViewMatrix * p;
  vViewPos = mv.xyz;
  gl_Position = projectionMatrix * mv;
}
`

const shardFragment = /* glsl */ `
uniform vec3 uColor;
uniform float uIntensity;
varying vec3 vViewPos;
void main() {
  vec3 n = normalize(cross(dFdx(vViewPos), dFdy(vViewPos)));
  float facet = 0.25 + 0.75 * abs(dot(n, normalize(vec3(0.3, 0.9, 0.4))));
  float fres = pow(1.0 - abs(dot(n, normalize(-vViewPos))), 2.0);
  vec3 col = uColor * (facet * 0.16 + fres * 0.38) * (0.6 + uIntensity * 0.6);
  gl_FragColor = vec4(col, 1.0);
}
`

function CrystalShards({ env, count }: { env: EnvironmentStyle; count: number }) {
  const meshRef = useRef<THREE.InstancedMesh>(null)
  const geometry = useMemo(() => new THREE.TetrahedronGeometry(1, 0), [])
  const material = useMemo(
    () =>
      new THREE.ShaderMaterial({
        vertexShader: shardVertex,
        fragmentShader: shardFragment,
        uniforms: { uColor: colorUniform(env.shardColor), uIntensity: { value: 0 } },
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      }),
    [],
  )
  useEffect(
    () => () => {
      geometry.dispose()
      material.dispose()
    },
    [geometry, material],
  )
  useEffect(() => {
    material.uniforms.uColor.value.set(env.shardColor)
  }, [env.shardColor, material])
  useEffect(() => {
    const mesh = meshRef.current
    if (!mesh) return
    const o = new THREE.Object3D()
    for (let i = 0; i < count; i++) {
      const a = Math.random() * Math.PI * 2
      // Well beyond the default camera distance (~30), so shards stay in the background.
      const r = 50 + Math.random() * 50
      o.position.set(Math.cos(a) * r, (Math.random() - 0.5) * 30, Math.sin(a) * r)
      o.rotation.set(Math.random() * 3, Math.random() * 3, Math.random() * 3)
      const s = 0.8 + Math.random() * 1.6
      o.scale.set(s * 0.5, s * 2.2, s * 0.5)
      o.updateMatrix()
      mesh.setMatrixAt(i, o.matrix)
    }
    mesh.instanceMatrix.needsUpdate = true
  }, [count])
  const groupRef = useRef<THREE.Group>(null)
  useFrame((_, dt) => {
    material.uniforms.uIntensity.value = analysisEngine.global.intensity
    if (groupRef.current) groupRef.current.rotation.y -= Math.min(dt, 0.1) * 0.01
  })
  return (
    <group ref={groupRef}>
      <instancedMesh key={count} ref={meshRef} args={[geometry, material, count]} frustumCulled={false} />
    </group>
  )
}

const STAR_COUNT = { low: 1500, medium: 3000, high: 5000 } as const
const DUST_COUNT = { low: 250, medium: 500, high: 900 } as const

/** Background universe, switched by the active visualization preset. */
export function Environment() {
  const preset = useSettingsStore((s) => s.preset)
  const density = useSettingsStore((s) => s.particleDensity)
  const quality = useUiStore((s) => s.quality)
  const env = PRESETS[preset].environment
  const stars = Math.round(STAR_COUNT[quality] * Math.min(1.25, density))
  const dust = Math.round(DUST_COUNT[quality] * Math.min(1.25, density))
  return (
    <group>
      <SkyDome env={env} />
      <Starfield env={env} count={stars} />
      <Dust env={env} count={dust} />
      {env.grid && <NeonGrid env={env} />}
      {env.shards && <CrystalShards env={env} count={quality === 'low' ? 20 : 42} />}
    </group>
  )
}
