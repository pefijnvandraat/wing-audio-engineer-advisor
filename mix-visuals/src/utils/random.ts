/** Deterministic pseudo-random generator (mulberry32). */
export function createRng(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** Fills `out` with deterministic values in [-1, 1). */
export function fillNoise(out: Float32Array, rng: () => number): Float32Array {
  for (let i = 0; i < out.length; i++) out[i] = rng() * 2 - 1
  return out
}
