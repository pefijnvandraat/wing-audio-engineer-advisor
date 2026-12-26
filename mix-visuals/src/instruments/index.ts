import { BassSphere } from './BassSphere'
import { DrumsBurst } from './DrumsBurst'
import { GuitarSpiral } from './GuitarSpiral'
import { MixSpectrum } from './MixSpectrum'
import { OtherNebula } from './OtherNebula'
import { PianoCrystals } from './PianoCrystals'
import { registerInstrument } from './registry'
import { StringsFilaments } from './StringsFilaments'
import { VocalsRibbons } from './VocalsRibbons'

/**
 * Built-in instrument visuals. To add a new instrument, create a component
 * that implements InstrumentVisualProps and register it here.
 */
export function registerBuiltInInstruments(): void {
  registerInstrument({ kind: 'vocals', visual: 'Flowing luminous ribbons', radius: 2.4, Component: VocalsRibbons })
  registerInstrument({ kind: 'drums', visual: 'Particle explosions and shockwaves', radius: 2.4, Component: DrumsBurst })
  registerInstrument({ kind: 'bass', visual: 'Glowing energy sphere', radius: 2.6, Component: BassSphere })
  registerInstrument({ kind: 'piano', visual: 'Floating crystals lit by notes', radius: 2.4, Component: PianoCrystals })
  registerInstrument({ kind: 'guitar', visual: 'Spiralling energy strands', radius: 2.4, Component: GuitarSpiral })
  registerInstrument({ kind: 'strings', visual: 'Flowing light filaments', radius: 2.8, Component: StringsFilaments })
  registerInstrument({ kind: 'other', visual: 'Swirling nebula', radius: 2.6, Component: OtherNebula })
  registerInstrument({ kind: 'mix', visual: 'Spectrum halo of the full mix', radius: 3.6, Component: MixSpectrum })
}
