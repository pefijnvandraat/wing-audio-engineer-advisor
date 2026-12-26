import { create } from 'zustand'
import type { EngineState } from '../audio/AudioEngine'
import type { TrackSource } from '../audio/types'

export interface TrackInfo {
  title: string
  source: TrackSource
  /** e.g. "AI separated - 6 stems (htdemucs_6s)". */
  detail: string
  trackId?: string
}

interface PlayerState {
  status: EngineState
  duration: number
  volume: number
  track: TrackInfo | null
  setStatus: (status: EngineState) => void
  setTrack: (track: TrackInfo | null, duration: number) => void
  setVolume: (volume: number) => void
}

export const usePlayerStore = create<PlayerState>()((set) => ({
  status: 'empty',
  duration: 0,
  volume: 0.8,
  track: null,
  setStatus: (status) => set({ status }),
  setTrack: (track, duration) => set({ track, duration }),
  setVolume: (volume) => set({ volume }),
}))
