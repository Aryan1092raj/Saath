import { describe, expect, it } from 'vitest'
import { PHRASE, phraseAt, voiceShape } from './turn'

describe('turn diagram', () => {
  it('carries the phrase from left to right through the ring, then starts again', () => {
    expect(phraseAt(0, 5)).toBe(-5)
    expect(phraseAt(3, 5)).toBeCloseTo(0)
    expect(phraseAt(5.99, 5)).toBeGreaterThan(4.9)
    expect(phraseAt(6, 5)).toBe(-5)
  })

  it('is silent outside the phrase and stays within 0..1 inside it', () => {
    expect(voiceShape(PHRASE)).toBe(0)
    expect(voiceShape(-PHRASE - 1)).toBe(0)
    for (let u = -PHRASE; u < PHRASE; u += 0.05) {
      expect(voiceShape(u)).toBeGreaterThanOrEqual(0)
      expect(voiceShape(u)).toBeLessThanOrEqual(1)
    }
  })
})
