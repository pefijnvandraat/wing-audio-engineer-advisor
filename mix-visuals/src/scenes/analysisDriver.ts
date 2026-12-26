import { analysisEngine, audioEngine } from '../app/controller'
import { useSettingsStore } from '../state/settingsStore'
import { useUiStore } from '../state/uiStore'

/**
 * Runs every stem's analysis for one frame. The 3D canvas calls it before
 * drawing; the Spectrum view calls it while the 3D canvas is paused.
 */
export function driveAnalysis(dt: number): void {
  const settings = useSettingsStore.getState()
  analysisEngine.stageActive = useUiStore.getState().viewMode === 'soundstage'
  const engineState = audioEngine.getState()
  analysisEngine.stagePlaying = engineState === 'playing' || engineState === 'live'
  analysisEngine.stageResponse = settings.stageResponse
  analysisEngine.update(dt, settings.sensitivity)
}
