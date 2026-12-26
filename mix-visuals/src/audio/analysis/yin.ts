/**
 * YIN fundamental-frequency estimator (de Cheveigné & Kawahara, 2002).
 *
 * The result is an estimate, not a note transcription: callers must respect
 * `confidence` and treat low-confidence frames as "no reliable pitch".
 */
export interface PitchEstimate {
  hz: number | null
  /** 1 - minimum of the cumulative mean normalized difference (0..1). */
  confidence: number
}

export interface YinOptions {
  minHz?: number
  maxHz?: number
  /** Absolute threshold on the normalized difference (lower = stricter). */
  threshold?: number
}

export function detectPitchYin(
  buffer: Float32Array,
  sampleRate: number,
  options: YinOptions = {},
): PitchEstimate {
  const minHz = options.minHz ?? 40
  const maxHz = options.maxHz ?? 2000
  const threshold = options.threshold ?? 0.15
  const w = Math.floor(buffer.length / 2)
  const tauMin = Math.max(2, Math.floor(sampleRate / maxHz))
  const tauMax = Math.min(w - 1, Math.ceil(sampleRate / minHz))
  if (tauMax <= tauMin + 2) return { hz: null, confidence: 0 }

  let energy = 0
  for (let i = 0; i < buffer.length; i++) energy += buffer[i] * buffer[i]
  if (energy / buffer.length < 1e-7) return { hz: null, confidence: 0 }

  const cmnd = new Float32Array(tauMax + 1)
  cmnd[0] = 1
  let runningSum = 0
  for (let tau = 1; tau <= tauMax; tau++) {
    let sum = 0
    for (let j = 0; j < w; j++) {
      const d = buffer[j] - buffer[j + tau]
      sum += d * d
    }
    runningSum += sum
    cmnd[tau] = runningSum > 0 ? (sum * tau) / runningSum : 1
  }

  let tauEstimate = -1
  for (let tau = tauMin; tau <= tauMax; tau++) {
    if (cmnd[tau] < threshold) {
      while (tau + 1 <= tauMax && cmnd[tau + 1] < cmnd[tau]) tau++
      tauEstimate = tau
      break
    }
  }

  if (tauEstimate < 0) {
    let best = tauMin
    for (let tau = tauMin + 1; tau <= tauMax; tau++) if (cmnd[tau] < cmnd[best]) best = tau
    return { hz: null, confidence: Math.max(0, 1 - cmnd[best]) }
  }

  let refined = tauEstimate
  if (tauEstimate > 1 && tauEstimate < tauMax) {
    const s0 = cmnd[tauEstimate - 1]
    const s1 = cmnd[tauEstimate]
    const s2 = cmnd[tauEstimate + 1]
    const denom = 2 * (2 * s1 - s2 - s0)
    if (Math.abs(denom) > 1e-12) refined = tauEstimate + (s2 - s0) / denom
  }
  const hz = sampleRate / refined
  if (hz < minHz || hz > maxHz) return { hz: null, confidence: 0 }
  return { hz, confidence: Math.max(0, Math.min(1, 1 - cmnd[tauEstimate])) }
}

/** Halves the sample rate by averaging sample pairs (cheap low-pass + decimate). */
export function decimateByTwo(input: Float32Array): Float32Array {
  const out = new Float32Array(Math.floor(input.length / 2))
  for (let i = 0; i < out.length; i++) out[i] = 0.5 * (input[2 * i] + input[2 * i + 1])
  return out
}
