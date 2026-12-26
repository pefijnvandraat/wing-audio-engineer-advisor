import { create } from 'zustand'
import type { StemDescriptor, StemKind } from '../audio/types'

export interface StemUiState {
  id: string
  kind: StemKind
  label: string
  muted: boolean
  solo: boolean
  visible: boolean
}

interface StemsState {
  stems: StemUiState[]
  selectedId: string | null
  hoveredId: string | null
  setStems: (stems: StemDescriptor[]) => void
  clear: () => void
  toggleMute: (id: string) => void
  toggleSolo: (id: string) => void
  toggleVisible: (id: string) => void
  select: (id: string | null) => void
  hover: (id: string | null) => void
  /** Clears every solo and mute so the complete mix is heard again. */
  restoreMix: () => void
}

function patch(stems: StemUiState[], id: string, fn: (s: StemUiState) => Partial<StemUiState>): StemUiState[] {
  return stems.map((s) => (s.id === id ? { ...s, ...fn(s) } : s))
}

export const useStemsStore = create<StemsState>()((set) => ({
  stems: [],
  selectedId: null,
  hoveredId: null,
  setStems: (stems) =>
    set({
      stems: stems.map((s) => ({ ...s, muted: false, solo: false, visible: true })),
      selectedId: null,
      hoveredId: null,
    }),
  clear: () => set({ stems: [], selectedId: null, hoveredId: null }),
  toggleMute: (id) => set((st) => ({ stems: patch(st.stems, id, (s) => ({ muted: !s.muted })) })),
  toggleSolo: (id) => set((st) => ({ stems: patch(st.stems, id, (s) => ({ solo: !s.solo })) })),
  toggleVisible: (id) =>
    set((st) => {
      const stems = patch(st.stems, id, (s) => ({ visible: !s.visible }))
      const hidden = stems.find((s) => s.id === id && !s.visible)
      return { stems, selectedId: hidden && st.selectedId === id ? null : st.selectedId }
    }),
  select: (id) => set({ selectedId: id }),
  hover: (id) => set({ hoveredId: id }),
  restoreMix: () => set((st) => ({ stems: st.stems.map((s) => ({ ...s, muted: false, solo: false })) })),
}))

/** True when the stem is currently audible given every mute/solo flag. */
export function isAudible(stem: StemUiState, all: StemUiState[]): boolean {
  if (stem.muted) return false
  const anySolo = all.some((s) => s.solo)
  return !anySolo || stem.solo
}
