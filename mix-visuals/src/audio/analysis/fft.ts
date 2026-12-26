/**
 * A small radix-2 FFT that reproduces the AnalyserNode frequency-data
 * algorithm from the Web Audio specification (Blackman window, 1/N scaling,
 * 20*log10 magnitude). Used for offline analysis and deterministic tests where
 * no AudioContext is available.
 */
export class SpectrumAnalyzer {
  readonly fftSize: number
  private readonly window: Float32Array
  private readonly re: Float32Array
  private readonly im: Float32Array

  constructor(fftSize = 2048) {
    if ((fftSize & (fftSize - 1)) !== 0) throw new Error('fftSize must be a power of two')
    this.fftSize = fftSize
    this.window = new Float32Array(fftSize)
    const a0 = 0.42
    const a1 = 0.5
    const a2 = 0.08
    for (let n = 0; n < fftSize; n++) {
      const x = (2 * Math.PI * n) / fftSize
      this.window[n] = a0 - a1 * Math.cos(x) + a2 * Math.cos(2 * x)
    }
    this.re = new Float32Array(fftSize)
    this.im = new Float32Array(fftSize)
  }

  /** Writes fftSize/2 dB values for the `fftSize` samples ending at `end`. */
  analyse(signal: Float32Array, end: number, outDb: Float32Array, outTime?: Float32Array): void {
    const n = this.fftSize
    const start = end - n
    for (let i = 0; i < n; i++) {
      const idx = start + i
      const v = idx >= 0 && idx < signal.length ? signal[idx] : 0
      if (outTime) outTime[i] = v
      this.re[i] = v * this.window[i]
      this.im[i] = 0
    }
    fftInPlace(this.re, this.im)
    for (let k = 0; k < n / 2 && k < outDb.length; k++) {
      const mag = Math.hypot(this.re[k], this.im[k]) / n
      outDb[k] = mag > 0 ? 20 * Math.log10(mag) : -160
    }
  }
}

export function fftInPlace(re: Float32Array, im: Float32Array): void {
  const n = re.length
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1
    for (; j & bit; bit >>= 1) j ^= bit
    j ^= bit
    if (i < j) {
      let t = re[i]
      re[i] = re[j]
      re[j] = t
      t = im[i]
      im[i] = im[j]
      im[j] = t
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len
    const wRe = Math.cos(ang)
    const wIm = Math.sin(ang)
    for (let i = 0; i < n; i += len) {
      let curRe = 1
      let curIm = 0
      for (let k = 0; k < len / 2; k++) {
        const aRe = re[i + k]
        const aIm = im[i + k]
        const bRe = re[i + k + len / 2] * curRe - im[i + k + len / 2] * curIm
        const bIm = re[i + k + len / 2] * curIm + im[i + k + len / 2] * curRe
        re[i + k] = aRe + bRe
        im[i + k] = aIm + bIm
        re[i + k + len / 2] = aRe - bRe
        im[i + k + len / 2] = aIm - bIm
        const nextRe = curRe * wRe - curIm * wIm
        curIm = curRe * wIm + curIm * wRe
        curRe = nextRe
      }
    }
  }
}
