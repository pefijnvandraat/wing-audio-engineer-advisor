import * as THREE from 'three'

/**
 * World positions of the instrument slots, updated every frame by each slot.
 * Read by the connection beams and the camera focus animation.
 */
export const slotPositions = new Map<string, THREE.Vector3>()

/** Shared ring rotation so every instrument orbits together as one composition. */
export const orbitClock = { rotation: 0 }
