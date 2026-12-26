import type { StemKind } from '../audio/types'
import type { InstrumentDefinition } from './types'

/**
 * Instrument visual registry. The core scene only asks this registry for the
 * visual of a stem kind; adding an instrument means registering a definition
 * (see instruments/index.ts) without touching the rendering engine.
 */
const registry = new Map<StemKind, InstrumentDefinition>()

export function registerInstrument(definition: InstrumentDefinition): void {
  registry.set(definition.kind, definition)
}

export function getInstrument(kind: StemKind): InstrumentDefinition {
  const def = registry.get(kind) ?? registry.get('other')
  if (!def) throw new Error(`No instrument visual registered for "${kind}" and no "other" fallback`)
  return def
}

export function hasInstrument(kind: StemKind): boolean {
  return registry.has(kind)
}

export function registeredKinds(): StemKind[] {
  return [...registry.keys()]
}
