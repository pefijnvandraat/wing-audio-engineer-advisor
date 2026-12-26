import { clamp01 } from './dsp'

/**
 * Adaptive-threshold onset detector operating on a spectral-flux signal.
 * An onset fires when the flux exceeds `mean + k * std + minFlux` of its
 * recent history, the stem is audible, and the refractory period has passed.
 */
export class OnsetDetector {
  private readonly history: Float32Array
  private index = 0
  private filled = 0
  private sinceLast = 999
  private wasAbove = false

  constructor(
    size = 36,
    private readonly k = 1.5,
    private readonly minFlux = 0.006,
    private readonly refractory = 0.09,
  ) {
    this.history = new Float32Array(size)
  }

  reset(): void {
    this.history.fill(0)
    this.index = 0
    this.filled = 0
    this.sinceLast = 999
    this.wasAbove = false
  }

  /** Returns the onset strength (0..1) when an onset fires, otherwise 0. */
  process(flux: number, dt: number, gateOpen: boolean): number {
    this.sinceLast += dt
    let mean = 0
    let sq = 0
    const n = this.filled
    for (let i = 0; i < n; i++) {
      mean += this.history[i]
    }
    mean = n > 0 ? mean / n : 0
    for (let i = 0; i < n; i++) {
      const d = this.history[i] - mean
      sq += d * d
    }
    const std = n > 1 ? Math.sqrt(sq / (n - 1)) : 0
    const threshold = mean + this.k * std + this.minFlux

    const above = flux > threshold
    let strength = 0
    if (gateOpen && above && !this.wasAbove && this.sinceLast >= this.refractory && n >= 4) {
      strength = clamp01(0.35 + (0.65 * (flux - threshold)) / (threshold + 1e-6))
      this.sinceLast = 0
    }
    this.wasAbove = above

    this.history[this.index] = flux
    this.index = (this.index + 1) % this.history.length
    if (this.filled < this.history.length) this.filled++
    return strength
  }
}
