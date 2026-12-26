import { useFrame } from '@react-three/fiber'
import { Bloom, ChromaticAberration, EffectComposer, ToneMapping, Vignette } from '@react-three/postprocessing'
import { ToneMappingMode, type BloomEffect } from 'postprocessing'
import { useMemo, useRef } from 'react'
import * as THREE from 'three'
import { analysisEngine } from '../app/controller'
import { useSettingsStore } from '../state/settingsStore'
import { useUiStore } from '../state/uiStore'
import { PRESETS } from './presets'

/** Bloom, subtle lens effects and filmic tone mapping. */
export function Effects() {
  const bloom = useSettingsStore((s) => s.bloomIntensity)
  const preset = useSettingsStore((s) => s.preset)
  const quality = useUiStore((s) => s.quality)
  const env = PRESETS[preset].environment
  const bloomRef = useRef<BloomEffect>(null)
  const offset = useMemo(() => new THREE.Vector2(env.chromatic, env.chromatic), [env.chromatic])

  useFrame(() => {
    const b = bloomRef.current
    if (!b) return
    const g = analysisEngine.global
    b.intensity = bloom * (1 + g.climaxPulse * 0.7 + g.intensity * 0.25)
  })

  return (
    <EffectComposer multisampling={0} enableNormalPass={false}>
      <Bloom
        ref={bloomRef}
        mipmapBlur
        intensity={bloom}
        luminanceThreshold={0.18}
        luminanceSmoothing={0.25}
        radius={0.78}
        levels={quality === 'low' ? 5 : 7}
      />
      <ChromaticAberration offset={offset} radialModulation={false} modulationOffset={0} />
      <Vignette eskil={false} offset={0.25} darkness={env.vignette} />
      <ToneMapping mode={ToneMappingMode.ACES_FILMIC} />
    </EffectComposer>
  )
}
