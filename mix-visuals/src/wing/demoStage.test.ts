import { describe, expect, it } from 'vitest'
import { DemoStage } from './demoStage'

describe('original synthetic soundstage', () => {
  it('produces measured demo frequency bands and stereo positions without audio playback', () => {
    const stage = new DemoStage()
    const parts = stage.sample()
    const guitar = parts.get('guitar')
    const piano = parts.get('piano')
    expect(guitar).toBeDefined()
    expect(piano).toBeDefined()
    expect(Math.max(...guitar!.energy)).toBeGreaterThan(0.015)
    expect(Math.max(...piano!.energy)).toBeGreaterThan(0.015)
    expect(guitar!.centerPan).toBeLessThan(0)
    expect(piano!.centerPan).toBeGreaterThan(0)
  }, 30000)
})
