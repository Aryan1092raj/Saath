import '../test/failOnConsole'
import { describe, expect, it } from 'vitest'
import { LEVEL_HOP_SECONDS, levelAt, loudnessEnvelope } from './levels'

describe('loudnessEnvelope', () => {
  it('gives one value per hop, loudest part at 1', () => {
    const rate = 1000
    const samples = new Float32Array(200)
    for (let i = 100; i < 200; i++) samples[i] = i % 2 ? 0.5 : -0.5
    const env = loudnessEnvelope(samples, rate)
    expect(env).toHaveLength(Math.ceil(200 / (rate * LEVEL_HOP_SECONDS)))
    expect(env[0]).toBe(0)
    expect(env[env.length - 1]).toBeCloseTo(1, 5)
  })

  it('returns zeros for silence', () => {
    const env = loudnessEnvelope(new Float32Array(400), 1000)
    expect(Array.from(env).every((v) => v === 0)).toBe(true)
  })
})

describe('levelAt', () => {
  it('reads the value for a time and is 0 outside the clip', () => {
    const env = new Float32Array([0.2, 0.8])
    expect(levelAt(env, 0)).toBeCloseTo(0.2)
    expect(levelAt(env, LEVEL_HOP_SECONDS * 1.5)).toBeCloseTo(0.8)
    expect(levelAt(env, 5)).toBe(0)
    expect(levelAt(null, 0)).toBe(0)
    expect(levelAt(env, Number.NaN)).toBe(0)
  })
})
