import { DemoStage } from './demoStage'
import type { ViewMode } from '../state/uiStore'

const demo = new DemoStage()
let spectrumGeneration = -1
let nextSpectrumAt = 0

self.onmessage = (event: MessageEvent<{ generation: number; mode: ViewMode }>) => {
  const { generation, mode } = event.data
  try {
    const now = performance.now()
    const wallNow = Date.now()
    const spectra: { capturedAt: number; mix: Float32Array; parts: Map<string, Float32Array> }[] = []
    if (mode === 'spectrum') {
      if (spectrumGeneration !== generation) {
        spectrumGeneration = generation
        nextSpectrumAt = Math.floor(wallNow / 50) * 50
      }
      nextSpectrumAt = Math.max(nextSpectrumAt, Math.ceil((wallNow - 2500) / 50) * 50)
      while (nextSpectrumAt <= wallNow) {
        spectra.push({ capturedAt: nextSpectrumAt, ...demo.spectra(now - (wallNow - nextSpectrumAt)) })
        nextSpectrumAt += 50
      }
    }
    self.postMessage({
      generation, mode, capturedAt: wallNow,
      features: demo.features(now),
      stages: mode === 'soundstage' ? demo.sample(now) : null,
      spectra: mode === 'spectrum' ? spectra : null,
    })
  } catch (error) {
    self.postMessage({ generation, error: error instanceof Error ? error.message : 'Synthetic demo analysis failed.' })
  }
}
