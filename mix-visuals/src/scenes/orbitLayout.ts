/**
 * Pure layout maths for the orbital composition (unit tested).
 *
 * Instruments are spaced evenly on a ring around the central anchor. The
 * ring turns slowly; active instruments drift slightly inward and upward so
 * they become more prominent, without ever crossing into a neighbour's space.
 */
export interface OrbitOptions {
  radius: number
  verticalAmplitude: number
  /** Fraction of the radius an instrument may move inward when fully active. */
  inwardPull: number
  /** Height an instrument rises when fully active. */
  lift: number
}

export const DEFAULT_ORBIT: OrbitOptions = {
  radius: 10,
  verticalAmplitude: 1.1,
  inwardPull: 0.12,
  lift: 0.9,
}

export function orbitRadiusFor(count: number, base = DEFAULT_ORBIT.radius): number {
  if (count <= 1) return 0
  if (count === 2) return base * 0.6
  return base * Math.max(0.75, Math.min(1.15, 0.55 + count * 0.085))
}

export function orbitAngle(index: number, count: number, rotation: number): number {
  return (index / Math.max(1, count)) * Math.PI * 2 + rotation
}

/**
 * Position of instrument `index` of `count`, given the ring `rotation` (radians)
 * and its prominence (0..1). Writes into `out` and returns it.
 */
export function orbitPosition(
  index: number,
  count: number,
  rotation: number,
  prominence: number,
  out: [number, number, number] = [0, 0, 0],
  options: OrbitOptions = DEFAULT_ORBIT,
): [number, number, number] {
  const radius = orbitRadiusFor(count, options.radius)
  if (radius === 0) {
    out[0] = 0
    out[1] = 0
    out[2] = 0
    return out
  }
  const p = Math.min(1, Math.max(0, prominence))
  const angle = orbitAngle(index, count, rotation)
  const r = radius * (1 - options.inwardPull * p)
  out[0] = Math.cos(angle) * r
  out[1] = Math.sin(angle * 2 + index * 1.3) * options.verticalAmplitude + p * options.lift
  out[2] = Math.sin(angle) * r
  return out
}

/** Smallest distance between any two instruments for a given layout state. */
export function minimumSeparation(count: number, rotation: number, prominences: number[]): number {
  let min = Infinity
  const a: [number, number, number] = [0, 0, 0]
  const b: [number, number, number] = [0, 0, 0]
  for (let i = 0; i < count; i++) {
    orbitPosition(i, count, rotation, prominences[i] ?? 0, a)
    for (let j = i + 1; j < count; j++) {
      orbitPosition(j, count, rotation, prominences[j] ?? 0, b)
      min = Math.min(min, Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]))
    }
  }
  return min
}

/**
 * Vertical field of view (degrees) that keeps the whole ring in view. Windows at
 * least as wide as `refAspect` use `baseFov`; narrower or portrait windows get a
 * wider vertical angle so the horizontal view stays the same, up to `maxFov`.
 */
export function fovForAspect(aspect: number, baseFov = 50, refAspect = 1.6, maxFov = 80): number {
  if (!(aspect > 0) || aspect >= refAspect) return baseFov
  const half = Math.atan((Math.tan((baseFov * Math.PI) / 360) * refAspect) / aspect)
  return Math.min(maxFov, (half * 360) / Math.PI)
}
