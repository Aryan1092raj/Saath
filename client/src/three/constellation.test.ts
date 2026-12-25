import '../test/failOnConsole'
import { describe, expect, it } from 'vitest'
import { MAX_ORBITERS, RING_RADIUS, constellationLayout, innerCount, orbitPoint, project, threadDots } from './constellation'

describe('constellation layout', () => {
  it('draws nobody for an empty or broken count', () => {
    expect(constellationLayout(0)).toEqual({ slots: [], overflow: 0 })
    expect(constellationLayout(-3).slots).toHaveLength(0)
    expect(constellationLayout(Number.NaN).slots).toHaveLength(0)
  })

  it('keeps up to five on one orbit, then opens a second', () => {
    expect(constellationLayout(5).slots.every((s) => s.ring === 0)).toBe(true)
    expect(innerCount(6)).toBe(3)
    expect(innerCount(7)).toBe(4)
    const six = constellationLayout(6).slots
    expect(six.filter((s) => s.ring === 0)).toHaveLength(3)
    expect(six.filter((s) => s.ring === 1)).toHaveLength(3)
    expect(six[3].radius).toBe(RING_RADIUS[1])
  })

  it('caps the drawing and counts the rest as overflow', () => {
    const l = constellationLayout(12)
    expect(l.slots).toHaveLength(MAX_ORBITERS)
    expect(l.overflow).toBe(12 - MAX_ORBITERS)
  })

  it('spaces members evenly and offsets the outer orbit', () => {
    const l = constellationLayout(8).slots
    const inner = l.filter((s) => s.ring === 0)
    const step = inner[1].phase - inner[0].phase
    expect(step).toBeCloseTo(Math.PI / 2)
    const outer = l.filter((s) => s.ring === 1)
    expect(outer[0].phase - inner[0].phase).toBeCloseTo(step / 2)
    expect(Math.sign(outer[0].speed)).toBe(-Math.sign(inner[0].speed))
  })

  it('puts a lone member straight in front of you, on its orbit', () => {
    const [slot] = constellationLayout(1).slots
    const p = orbitPoint(slot, 0)
    expect(Math.hypot(p[0], p[1], p[2])).toBeCloseTo(slot.radius)
    expect(p[0]).toBeCloseTo(0)
    // phase -90deg: behind the centre in z, raised by the tilt
    expect(p[2]).toBeLessThan(0)
    expect(p[1]).toBeGreaterThan(0)
  })

  it('moves members along the orbit over time without leaving it', () => {
    const [slot] = constellationLayout(3).slots
    const a = orbitPoint(slot, 0)
    const b = orbitPoint(slot, 10)
    expect(a).not.toEqual(b)
    expect(Math.hypot(...b)).toBeCloseTo(slot.radius)
  })
})

describe('fallback drawing', () => {
  it('projects to SVG space and scales nearer members up', () => {
    const near = project([1, 1, 1], 40, 160, 100)
    expect(near).toEqual({ x: 200, y: 60, depth: 1.14 })
    expect(project([0, 0, -1], 40, 160, 100).depth).toBeLessThan(1)
  })

  it('lays thread dots between two points, biggest mid-way, ends clear', () => {
    const dots = threadDots({ x: 0, y: 0 }, { x: 100, y: 0 }, 10, 2)
    expect(dots).toHaveLength(9)
    expect(dots[0].x).toBeGreaterThan(0)
    expect(dots.at(-1)!.x).toBeLessThan(100)
    const mid = dots[4]
    expect(mid.r).toBe(2)
    expect(dots[0].r).toBeLessThan(mid.r)
    expect(threadDots({ x: 0, y: 0 }, { x: 1, y: 0 }, 10, 2).length).toBeGreaterThanOrEqual(2)
  })
})
