import { create } from 'zustand'

export interface WingVisualPair {
  id: 'foh' | 'livestream'
  label: string
  leftDbfs: number
  rightDbfs: number
}

function validPair(pair: WingVisualPair): boolean {
  return (pair.id === 'foh' || pair.id === 'livestream') && typeof pair.label === 'string' &&
    Number.isFinite(pair.leftDbfs) && Number.isFinite(pair.rightDbfs) &&
    pair.leftDbfs <= 0 && pair.rightDbfs <= 0 && pair.leftDbfs >= -160 && pair.rightDbfs >= -160
}

export function pairBalance(pair: WingVisualPair): number | null {
  if (!validPair(pair) || Math.max(pair.leftDbfs, pair.rightDbfs) < -120) return null
  const left = Math.pow(10, pair.leftDbfs / 20)
  const right = Math.pow(10, pair.rightDbfs / 20)
  return (right - left) / (right + left)
}

interface PairState {
  pairs: WingVisualPair[]
  replace: (pairs: WingVisualPair[]) => void
}

export const useStagePairs = create<PairState>((set) => ({
  pairs: [],
  replace: (pairs) => set({ pairs: [...new Map(pairs.filter(validPair).map((pair) => [pair.id, pair])).values()].slice(0, 2) }),
}))
