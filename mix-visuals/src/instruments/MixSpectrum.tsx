import { useFrame } from '@react-three/fiber'
import { useMemo, useRef } from 'react'
import * as THREE from 'three'
import { SPECTRUM_BANDS } from '../audio/types'
import { getGlowTexture } from '../utils/textures'
import { useDisposable } from './shared'
import type { InstrumentVisualProps } from './types'

const BARS = SPECTRUM_BANDS * 2

/**
 * Full mix (no separation available): a circular spectrum halo around a
 * pulsing orb. It intentionally does not pretend to show separate instruments.
 */
export function MixSpectrum({ features, palette, dynamics }: InstrumentVisualProps) {
  const barsRef = useRef<THREE.InstancedMesh>(null)
  const orbRef = useRef<THREE.Mesh>(null)
  const glowRef = useRef<THREE.Sprite>(null)
  const geometry = useDisposable(useMemo(() => new THREE.BoxGeometry(0.16, 1, 0.16), []))
  const material = useDisposable(useMemo(() => new THREE.MeshBasicMaterial({ toneMapped: false }), []))
  const tmp = useMemo(
    () => ({
      o: new THREE.Object3D(),
      c: new THREE.Color(),
      a: new THREE.Color(palette.primary),
      b: new THREE.Color(palette.accent),
      s: new THREE.Color(palette.secondary),
    }),
    [palette],
  )
  const spin = useRef(0)

  useFrame((_, dt) => {
    const bars = barsRef.current
    if (!bars) return
    const d = dynamics.current
    spin.current += dt * (0.08 + features.level * 0.2)
    for (let i = 0; i < BARS; i++) {
      const band = i < SPECTRUM_BANDS ? i : BARS - 1 - i
      const v = features.spectrum[band]
      const angle = (i / BARS) * Math.PI * 2 + spin.current
      const h = 0.15 + v * 3.2 * d.motion
      const o = tmp.o
      o.position.set(Math.cos(angle) * 3.4, 0, Math.sin(angle) * 3.4)
      o.rotation.set(0, -angle, Math.PI / 2)
      o.scale.set(1, h, 1)
      o.updateMatrix()
      bars.setMatrixAt(i, o.matrix)
      tmp.c.copy(tmp.a).lerp(tmp.b, band / SPECTRUM_BANDS).multiplyScalar((0.4 + v * 2.2) * d.brightness)
      bars.setColorAt(i, tmp.c)
    }
    bars.instanceMatrix.needsUpdate = true
    if (bars.instanceColor) bars.instanceColor.needsUpdate = true
    const orb = orbRef.current
    if (orb) {
      orb.scale.setScalar(1 + features.level * 0.5 + features.pulse * 0.2)
      ;(orb.material as THREE.MeshBasicMaterial).color.copy(tmp.s).multiplyScalar((0.6 + features.level * 2) * d.brightness)
    }
    const glow = glowRef.current
    if (glow) {
      glow.scale.setScalar(7 + features.level * 5)
      ;(glow.material as THREE.SpriteMaterial).opacity = (0.2 + features.level * 0.5) * d.brightness
    }
  })

  return (
    <group>
      <instancedMesh ref={barsRef} args={[geometry, material, BARS]} frustumCulled={false} />
      <mesh ref={orbRef}>
        <sphereGeometry args={[1.2, 48, 32]} />
        <meshBasicMaterial toneMapped={false} />
      </mesh>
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
