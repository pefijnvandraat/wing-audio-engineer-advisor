import { SpectrumAnalyzer } from '../audio/analysis/fft'
import { FeatureExtractor } from '../audio/analysis/FeatureExtractor'
import { StereoFieldExtractor, SOUNDSTAGE_FFT_SIZE } from '../audio/analysis/soundstage'
import type { SoundstageFeatures, StereoFrame } from '../audio/analysis/soundstage'
import { generateDemoSong } from '../audio/demo/demoSong'
import { renderDemoStereo } from '../audio/demo/stereoMix'
import type { AudioFeatures, StemKind } from '../audio/types'

interface DemoPart {
  left: Float32Array
  right: Float32Array
  side: Float32Array
  analyzer: SpectrumAnalyzer
  extractor: StereoFieldExtractor
  frame: StereoFrame
  mid: Float32Array
  spectrumAnalyzer: SpectrumAnalyzer
  featureAnalyzer: SpectrumAnalyzer
  featureExtractor: FeatureExtractor
}

/**
 * The upstream deterministic demo is analyzed entirely in memory. Its results
 * are never used for a live input or sent to an audio device.
 */
export class DemoStage {
  private readonly sampleRate = 44100
  private readonly parts = new Map<StemKind, DemoPart>()
  private readonly mix: Float32Array
  private readonly mixAnalyzer = new SpectrumAnalyzer(4096)
  private readonly startedAt = performance.now()

  constructor() {
    const song = generateDemoSong({ sampleRate: this.sampleRate, duration: 14 })
    this.mix = new Float32Array(Math.round(this.sampleRate * song.duration))
    for (const [kind, { left, right }] of renderDemoStereo(song)) {
      const side = new Float32Array(left.length)
      const mid = new Float32Array(left.length)
      for (let i = 0; i < side.length; i++) {
        side[i] = (left[i] - right[i]) / 2
        mid[i] = (left[i] + right[i]) / 2
        this.mix[i] += mid[i] / song.stems.length
      }
      this.parts.set(kind, {
        left, right, side, mid, spectrumAnalyzer: new SpectrumAnalyzer(4096),
        featureAnalyzer: new SpectrumAnalyzer(2048), featureExtractor: new FeatureExtractor(this.sampleRate, 2048),
        analyzer: new SpectrumAnalyzer(SOUNDSTAGE_FFT_SIZE),
        extractor: new StereoFieldExtractor(this.sampleRate, SOUNDSTAGE_FFT_SIZE, 2, kind),
        frame: {
          leftDb: new Float32Array(SOUNDSTAGE_FFT_SIZE / 2),
          rightDb: new Float32Array(SOUNDSTAGE_FFT_SIZE / 2),
          sideDb: new Float32Array(SOUNDSTAGE_FFT_SIZE / 2),
          leftTime: new Float32Array(SOUNDSTAGE_FFT_SIZE),
          rightTime: new Float32Array(SOUNDSTAGE_FFT_SIZE),
          sideTime: new Float32Array(SOUNDSTAGE_FFT_SIZE),
        },
      })
    }
  }

  private position(now: number): number {
    return Math.round((12 + ((now - this.startedAt) / 1000 % 2 + 2) % 2) * this.sampleRate)
  }

  sample(now = performance.now()): Map<StemKind, SoundstageFeatures> {
    const out = new Map<StemKind, SoundstageFeatures>()
    const end = this.position(now)
    for (const [kind, part] of this.parts) {
      const { frame, analyzer } = part
      analyzer.analyse(part.left, end, frame.leftDb, frame.leftTime)
      analyzer.analyse(part.right, end, frame.rightDb!, frame.rightTime!)
      analyzer.analyse(part.side, end, frame.sideDb!, frame.sideTime!)
      out.set(kind, part.extractor.process(frame, 0.1, { onsetCount: 0, timeSinceOnset: 10 },
        { sensitivity: 1, response: 0.6 }))
    }
    return out
  }

  spectra(now = performance.now()): { mix: Float32Array; parts: Map<StemKind, Float32Array> } {
    const end = this.position(now)
    const mix = new Float32Array(2048)
    this.mixAnalyzer.analyse(this.mix, end, mix)
    const parts = new Map<StemKind, Float32Array>()
    for (const [kind, part] of this.parts) {
      const bins = new Float32Array(2048)
      part.spectrumAnalyzer.analyse(part.mid, end, bins)
      parts.set(kind, bins)
    }
    return { mix, parts }
  }

  features(now = performance.now()): Map<StemKind, AudioFeatures> {
    const end = this.position(now)
    const parts = new Map<StemKind, AudioFeatures>()
    for (const [kind, part] of this.parts) {
      const bins = new Float32Array(1024)
      const time = new Float32Array(2048)
      part.featureAnalyzer.analyse(part.mid, end, bins, time)
      parts.set(kind, part.featureExtractor.process(bins, time, 0.1, 1))
    }
    return parts
  }
}
