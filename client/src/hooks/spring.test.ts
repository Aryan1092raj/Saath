import '../test/failOnConsole'
import { describe, expect, it } from 'vitest'
import { SPRINGS, follow, isSettled, stepSpring, type Spring } from './spring'

function run(cfg: { stiffness: number; damping: number }, target: number, seconds: number, dt = 1 / 60) {
  let s: Spring = { x: 0, v: 0 }
  let peak = 0
  for (let t = 0; t < seconds; t += dt) {
    s = stepSpring(s, target, cfg, dt)
    peak = Math.max(peak, s.x)
  }
  return { s, peak }
}

describe('stepSpring', () => {
  it('settles on the target', () => {
    for (const cfg of Object.values(SPRINGS)) {
      const { s } = run(cfg, 10, 2)
      expect(s.x).toBeCloseTo(10, 2)
      expect(isSettled(s, 10)).toBe(true)
    }
  })

  it('the magnet overshoots a little; the ring does not wobble', () => {
    expect(run(SPRINGS.magnet, 10, 2).peak).toBeGreaterThan(10.2)
    expect(run(SPRINGS.ring, 10, 2).peak).toBeLessThan(10.05)
  })

  it('the cursor ring catches up within a third of a second', () => {
    expect(run(SPRINGS.ring, 100, 0.33).s.x).toBeGreaterThan(95)
  })

  it('stays stable on a very slow frame', () => {
    const s = stepSpring({ x: 0, v: 0 }, 10, SPRINGS.magnet, 1)
    expect(Number.isFinite(s.x)).toBe(true)
    expect(Math.abs(s.x - 10)).toBeLessThan(10)
  })

  it('gives the same result at 30 and 120 fps', () => {
    const a = run(SPRINGS.tilt, 1, 0.5, 1 / 30).s.x
    const b = run(SPRINGS.tilt, 1, 0.5, 1 / 120).s.x
    expect(Math.abs(a - b)).toBeLessThan(0.02)
  })

  it('does nothing for a zero or negative dt', () => {
    expect(stepSpring({ x: 3, v: 1 }, 0, SPRINGS.ring, 0)).toEqual({ x: 3, v: 1 })
    expect(stepSpring({ x: 3, v: 1 }, 0, SPRINGS.ring, -1)).toEqual({ x: 3, v: 1 })
  })
})

describe('isSettled', () => {
  it('needs both position and speed near rest', () => {
    expect(isSettled({ x: 5.001, v: 0 }, 5)).toBe(true)
    expect(isSettled({ x: 5.001, v: 2 }, 5)).toBe(false)
    expect(isSettled({ x: 5.5, v: 0 }, 5)).toBe(false)
  })
})

describe('follow', () => {
  it('closes a share of the gap that adds up the same at any frame rate', () => {
    const one = follow(10, 1 / 30)
    const half = follow(10, 1 / 60)
    expect(1 - (1 - half) ** 2).toBeCloseTo(one, 10)
    expect(follow(10, 0)).toBe(0)
    expect(follow(10, 100)).toBeCloseTo(1)
  })
})
