import { Html } from '@react-three/drei'
import { paletteFor } from '../instruments/palettes'
import { panToX } from '../scenes/soundstage/stageLayout'
import { useSettingsStore } from '../state/settingsStore'
import { labelTarget } from './labelTarget'
import { pairBalance, useStagePairs } from './stagePairs'

/** Overall balance markers sit below the frequency plot; frequency and depth are not inferred. */
export function PairMarkers() {
  const pairs = useStagePairs((state) => state.pairs)
  const palette = paletteFor(useSettingsStore((state) => state.theme), 'mix')
  return (
    <group name="wing-measured-pair-balances">
      {pairs.map((pair) => {
        const balance = pairBalance(pair)
        if (balance === null) return null
        const color = pair.id === 'foh' ? palette.primary : palette.accent
        return (
          <group key={pair.id} position={[panToX(balance), -1.05, 0]}>
            <mesh>
              <sphereGeometry args={[0.22, 16, 12]} />
              <meshBasicMaterial color={color} toneMapped={false} />
            </mesh>
            <Html portal={labelTarget} center position={[0, pair.id === 'foh' ? -0.4 : -2, 0]} style={{ pointerEvents: 'none' }}>
              <span className="instrument-label">{pair.label} · L/R balance</span>
            </Html>
          </group>
        )
      })}
    </group>
  )
}
