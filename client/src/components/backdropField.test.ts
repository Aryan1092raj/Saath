import '../test/failOnConsole'
import { describe, expect, it } from 'vitest'
import {
  PULL,
  RIPPLE,
  bendToward,
  liveRipples,
  mulberry32,
  parseHex,
  pointerFalloff,
  ramp,
  ribbonField,
  rippleBoost,
  twinkleAlpha,
  twinkleAt,
  twinkles,
} from './backdropField'

const opts = { spacing: 15, halfWidth: 160, maxR: 3.8, buckets: 6 }

describe('ribbonField', () => {
  it('keeps dots on screen, within size and colour range', () => {
    const dots = ribbonField(1366, 768, 3.2, opts)
    expect(dots.length).toBeGreaterThan(300)
    expect(dots.length).toBeLessThan(4000)
    for (const d of dots) {
      expect(d.x).toBeGreaterThan(-5)
      expect(d.x).toBeLessThan(1371)
      expect(d.y).toBeGreaterThan(-5)
      expect(d.y).toBeLessThan(773)
      expect(d.r).toBeGreaterThan(0.39)
      expect(d.r).toBeLessThanOrEqual(3.8)
      expect(d.c).toBeGreaterThanOrEqual(0)
      expect(d.c).toBeLessThan(6)
    }
  })

  it('grades orange to amber along its length', () => {
    const dots = ribbonField(1366, 768, 0, opts)
    const left = dots.filter((d) => d.x < 300)
    const right = dots.filter((d) => d.x > 1066)
    const avg = (xs: typeof dots) => xs.reduce((s, d) => s + d.c, 0) / xs.length
    expect(avg(left)).toBeLessThan(avg(right))
  })

  it('is deterministic and empty for a zero-size view', () => {
    expect(ribbonField(800, 600, 1, opts)).toEqual(ribbonField(800, 600, 1, opts))
    expect(ribbonField(0, 600, 1, opts)).toEqual([])
  })
})

describe('twinkles', () => {
  it('puts most sparkles in the side margins and below the top bar', () => {
    const stars = twinkles(1600, 900, 40, 1200, 56)
    const inMargins = stars.filter((s) => s.x < 200 || s.x > 1400)
    expect(inMargins.length / stars.length).toBeGreaterThan(0.6)
    for (const s of stars) expect(s.y).toBeGreaterThanOrEqual(56)
  })

  it('keeps brightness between 0 and its base', () => {
    const [s] = twinkles(1000, 800, 1, 900, 0)
    for (let t = 0; t < 20; t += 0.37) {
      const a = twinkleAlpha(s, t)
      expect(a).toBeGreaterThanOrEqual(0)
      expect(a).toBeLessThanOrEqual(s.base + 1e-9)
    }
  })
})

describe('colour helpers', () => {
  it('parses hex and builds a ramp', () => {
    expect(parseHex(' #ff6a1a ')).toEqual([255, 106, 26])
    expect(parseHex('#fc6')).toEqual([255, 204, 102])
    expect(parseHex('orange')).toBeNull()
    expect(ramp([0, 0, 0], [255, 255, 255], 3)).toEqual(['rgb(0 0 0)', 'rgb(128 128 128)', 'rgb(255 255 255)'])
  })

  it('mulberry32 repeats for the same seed', () => {
    const a = mulberry32(3)
    const b = mulberry32(3)
    expect([a(), a(), a()]).toEqual([b(), b(), b()])
  })
})

describe('cursor', () => {
  it('falls off softly from 1 at the cursor to 0 at the radius', () => {
    expect(pointerFalloff(0, 140)).toBe(1)
    const a = pointerFalloff(40, 140)
    const b = pointerFalloff(100, 140)
    expect(a).toBeLessThan(1)
    expect(b).toBeLessThan(a)
    expect(b).toBeGreaterThan(0)
    expect(pointerFalloff(140, 140)).toBe(0)
    expect(pointerFalloff(500, 140)).toBe(0)
    expect(pointerFalloff(10, 0)).toBe(0)
    expect(pointerFalloff(Number.NaN, 140)).toBe(0)
  })

  it('bends the ribbon toward the cursor, a little and only nearby', () => {
    expect(bendToward(0, 0, 0, 200, 1)).toBeCloseTo(PULL.max)
    expect(bendToward(0, 0, 0, -200, 1)).toBeCloseTo(-PULL.max)
    expect(bendToward(0, 0, 0, 30, 1)).toBeCloseTo(30 * PULL.share)
    expect(Math.abs(bendToward(0, 900, 0, 200, 1))).toBeLessThan(0.01) // far along the ribbon
    expect(bendToward(0, 0, 0, 200, 0)).toBe(0) // faded out
  })

  it('moves dots toward the cursor when pulled', () => {
    const w = 1366
    const h = 768
    const cx = 683
    const cy = 120 // above the ribbon's middle
    const near = (dots: ReturnType<typeof ribbonField>) => dots.filter((d) => Math.hypot(d.x - cx, d.y - cy) < 260).length
    const still = ribbonField(w, h, 0, opts)
    const pulled = ribbonField(w, h, 0, { ...opts, pull: { x: cx, y: cy, amount: 1 } })
    expect(near(pulled)).toBeGreaterThan(near(still))
    // amount 0 is the same as no pull
    expect(ribbonField(w, h, 0, { ...opts, pull: { x: cx, y: cy, amount: 0 } })).toEqual(still)
  })
})

describe('ripples', () => {
  it('spreads as a ring and fades out over its life', () => {
    const r = [{ x: 0, y: 0, t0: 10 }]
    const at = (dist: number, t: number) => rippleBoost(dist, 0, r, t)
    // the ring is near the centre at first, further out later
    expect(at(0, 10)).toBeGreaterThan(0.9)
    const t = 10.3
    const ring = RIPPLE.speed * 0.3
    expect(at(ring, t)).toBeGreaterThan(at(0, t))
    expect(at(ring, t)).toBeGreaterThan(at(ring + 200, t))
    // weaker later, gone after its life
    expect(at(RIPPLE.speed * 1.2, 11.2)).toBeLessThan(at(ring, t))
    expect(at(RIPPLE.speed * RIPPLE.life, 10 + RIPPLE.life)).toBe(0)
    expect(at(0, 9)).toBe(0) // not started yet
  })

  it('drops ripples once their life is over', () => {
    const list = [
      { x: 0, y: 0, t0: 0 },
      { x: 0, y: 0, t0: 1 },
    ]
    expect(liveRipples(list, 1.2)).toHaveLength(2)
    expect(liveRipples(list, RIPPLE.life + 0.1)).toEqual([{ x: 0, y: 0, t0: 1 }])
    expect(liveRipples(list, 10)).toEqual([])
  })

  it('twinkles from an accumulated angle the same way as from time', () => {
    const [s] = twinkles(1000, 800, 1, 900, 0)
    expect(twinkleAt(s, 3.7 * s.speed)).toBeCloseTo(twinkleAlpha(s, 3.7))
  })
})
