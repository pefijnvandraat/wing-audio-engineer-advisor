import { Html } from '@react-three/drei'
import { useMemo, useRef } from 'react'
import { createAudioFeatures } from '../audio/types'
import { MixSpectrum } from '../instruments/MixSpectrum'
import { paletteFor } from '../instruments/palettes'
import type { InstrumentDynamics } from '../instruments/types'
import { useSettingsStore } from '../state/settingsStore'
import { useUiStore } from '../state/uiStore'
import { labelTarget } from './labelTarget'
import { useWingPreferences } from './preferences'
import { useStagePairs, type WingVisualPair } from './stagePairs'

function PairMix({ pair }: { pair: WingVisualPair }) {
  const features = useMemo(createAudioFeatures, [])
  const theme = useSettingsStore((state) => state.theme)
  const quality = useUiStore((state) => state.quality)
  const reduced = useWingPreferences((state) => state.reducedMotion)
  const dynamics = useRef<InstrumentDynamics>({ emphasis: 0, brightness: 1, motion: 1 })
  const power = (Math.pow(10, pair.leftDbfs / 10) + Math.pow(10, pair.rightDbfs / 10)) / 2
  const db = power > 0 ? 10 * Math.log10(power) : -160
  features.level = Math.max(0, Math.min(1, (db + 60) / 60))
  features.activity = features.level
  dynamics.current.motion = reduced ? 0 : 1
  return (
    <group name={`wing-mix-${pair.id}`} position={[pair.id === 'foh' ? -4.8 : 4.8, -1.5, 1.2]} scale={0.45}>
      <MixSpectrum features={features} global={{ intensity: 0, longIntensity: 0, crescendo: 0, quiet: 1, climax: false, climaxPulse: 0 }}
        palette={paletteFor(theme, 'mix')} dynamics={dynamics} density={1} detail={quality} />
      <Html portal={labelTarget} center position={[0, 2.2, 0]} style={{ pointerEvents: 'none' }}>
        <span className="instrument-label">{pair.label}</span>
      </Html>
    </group>
  )
}

export function PairMixes() {
  const pairs = useStagePairs((state) => state.pairs)
  return <>{pairs.map((pair) => <PairMix key={pair.id} pair={pair} />)}</>
}
