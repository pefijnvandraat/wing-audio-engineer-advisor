import { create } from 'zustand'

interface WingPreferences {
  reducedMotion: boolean
  setReducedMotion: (value: boolean) => void
}

export const useWingPreferences = create<WingPreferences>()((set) => ({
  reducedMotion: false,
  setReducedMotion: (reducedMotion) => set({ reducedMotion }),
}))
