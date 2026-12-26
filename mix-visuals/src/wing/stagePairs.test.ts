import { describe, expect, it } from 'vitest'
import { pairBalance, useStagePairs } from './stagePairs'

describe('measured pair balance', () => {
  it('uses only finite audible measured L/R levels', () => {
    const pair = { id: 'foh' as const, label: 'FOH', leftDbfs: -12, rightDbfs: -12 }
    expect(pairBalance(pair)).toBeCloseTo(0)
    expect(pairBalance({ ...pair, rightDbfs: -6 })).toBeGreaterThan(0)
    expect(pairBalance({ ...pair, leftDbfs: NaN })).toBeNull()
    expect(pairBalance({ ...pair, leftDbfs: -140, rightDbfs: -140 })).toBeNull()
    useStagePairs.getState().replace([pair, { ...pair, id: 'livestream', rightDbfs: NaN }])
    expect(useStagePairs.getState().pairs).toEqual([pair])
    const silent = { ...pair, id: 'livestream' as const, leftDbfs: -140, rightDbfs: -140 }
    useStagePairs.getState().replace([pair, silent, { ...pair, leftDbfs: -18 }])
    expect(useStagePairs.getState().pairs).toEqual([{ ...pair, leftDbfs: -18 }, silent])
    expect(pairBalance(silent)).toBeNull()
    useStagePairs.getState().replace([])
  })
})
