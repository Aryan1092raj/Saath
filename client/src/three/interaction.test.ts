import '../test/failOnConsole'
import { describe, expect, it } from 'vitest'
import {
  BRIDGE_ORBIT,
  CONSTELLATION_SPIN,
  ORBIT_REST,
  dragAxis,
  orbitDrag,
  orbitGrab,
  orbitKey,
  orbitRelease,
  orbitSettled,
  orbitStep,
  parallaxTarget,
  pulseStrength,
  toNdc,
  wavePosition,
  type OrbitState,
} from './interaction'

const run = (s: OrbitState, seconds: number, target?: { yaw: number; pitch: number }, o = BRIDGE_ORBIT) => {
  let x = s
  for (let t = 0; t < seconds; t += 1 / 60) x = orbitStep(x, 1 / 60, o, target)
  return x
}

describe('drag math', () => {
  it('turns with the drag and stops at the limits', () => {
    let s = orbitGrab(ORBIT_REST)
    s = orbitDrag(s, 50, -20, 1 / 60, BRIDGE_ORBIT)
    expect(s.yaw).toBeCloseTo(50 * BRIDGE_ORBIT.sensitivity)
    expect(s.pitch).toBeCloseTo(-20 * BRIDGE_ORBIT.sensitivity)
    s = orbitDrag(s, 5000, 5000, 1 / 60, BRIDGE_ORBIT)
    expect(s.yaw).toBe(BRIDGE_ORBIT.limits.yaw)
    expect(s.pitch).toBe(BRIDGE_ORBIT.limits.pitch)
    s = orbitDrag(s, -99999, -99999, 1 / 60, BRIDGE_ORBIT)
    expect(s.yaw).toBe(-BRIDGE_ORBIT.limits.yaw)
    expect(s.pitch).toBe(-BRIDGE_ORBIT.limits.pitch)
  })

  it('spins freely when there is no limit', () => {
    let s = orbitGrab(ORBIT_REST)
    for (let i = 0; i < 20; i++) s = orbitDrag(s, 100, 40, 1 / 60, CONSTELLATION_SPIN)
    expect(s.yaw).toBeCloseTo(2000 * CONSTELLATION_SPIN.sensitivity)
    expect(s.pitch).toBe(0) // no pitch axis at all
  })

  it('does not move on its own while held', () => {
    const held = orbitDrag(orbitGrab(ORBIT_REST), 40, 0, 1 / 60, BRIDGE_ORBIT)
    expect(orbitStep(held, 0.5, BRIDGE_ORBIT)).toBe(held)
  })

  it('springs back to rest with damping once released, without overshooting far', () => {
    const held = orbitDrag(orbitGrab(ORBIT_REST), 80, 30, 1 / 60, BRIDGE_ORBIT)
    let s = orbitRelease(held)
    let minYaw = s.yaw
    for (let t = 0; t < 1.5; t += 1 / 60) {
      s = orbitStep(s, 1 / 60, BRIDGE_ORBIT)
      minYaw = Math.min(minYaw, s.yaw)
    }
    expect(Math.abs(s.yaw)).toBeLessThan(0.003)
    expect(Math.abs(s.pitch)).toBeLessThan(0.003)
    expect(minYaw).toBeGreaterThan(-0.1) // overshoot stays small
    expect(orbitSettled(run(s, 1), BRIDGE_ORBIT)).toBe(true)
  })

  it('eases toward a parallax target instead of rest when one is given', () => {
    const goal = parallaxTarget(1, -1)
    const s = run(ORBIT_REST, 2, goal)
    expect(s.yaw).toBeCloseTo(goal.yaw, 2)
    expect(s.pitch).toBeCloseTo(goal.pitch, 2)
  })

  it('coasts and slows down after a flick when there is no spring', () => {
    let s = orbitGrab(ORBIT_REST)
    s = orbitDrag(s, 60, 0, 1 / 60, CONSTELLATION_SPIN)
    s = orbitRelease(s)
    const before = s.yaw
    s = orbitStep(s, 1 / 60, CONSTELLATION_SPIN)
    expect(s.yaw).toBeGreaterThan(before)
    const later = run(s, 6, undefined, CONSTELLATION_SPIN)
    expect(Math.abs(later.vYaw)).toBeLessThan(0.01)
    expect(orbitSettled(later, CONSTELLATION_SPIN)).toBe(true)
  })

  it('caps the release speed', () => {
    const wild = orbitRelease({ ...ORBIT_REST, vYaw: 500, vPitch: -500, dragging: true }, 12)
    expect(wild.vYaw).toBe(12)
    expect(wild.vPitch).toBe(-12)
    expect(wild.dragging).toBe(false)
  })

  it('lands at once in reduced motion', () => {
    const s = orbitRelease(orbitDrag(orbitGrab(ORBIT_REST), 80, 30, 1 / 60, BRIDGE_ORBIT))
    expect(orbitStep(s, 0, BRIDGE_ORBIT, { yaw: 0, pitch: 0 }, true)).toEqual({ ...ORBIT_REST })
    // a free spin keeps its angle but stops
    const spun = orbitStep({ ...ORBIT_REST, yaw: 1.2, vYaw: 3 }, 0, CONSTELLATION_SPIN, undefined, true)
    expect(spun.yaw).toBe(1.2)
    expect(spun.vYaw).toBe(0)
  })
})

describe('keyboard', () => {
  it('turns by a step on the arrow keys and resets on Home', () => {
    const right = orbitKey(ORBIT_REST, 'ArrowRight', BRIDGE_ORBIT)!
    expect(right.yaw).toBeCloseTo(BRIDGE_ORBIT.keyStep)
    const up = orbitKey(right, 'ArrowUp', BRIDGE_ORBIT)!
    expect(up.pitch).toBeCloseTo(-BRIDGE_ORBIT.keyStep)
    expect(orbitKey(up, 'Home', BRIDGE_ORBIT)).toEqual({ ...ORBIT_REST })
  })

  it('stays inside the limits and ignores other keys', () => {
    let s = ORBIT_REST
    for (let i = 0; i < 20; i++) s = orbitKey(s, 'ArrowLeft', BRIDGE_ORBIT)!
    expect(s.yaw).toBe(-BRIDGE_ORBIT.limits.yaw)
    expect(orbitKey(s, 'Enter', BRIDGE_ORBIT)).toBeNull()
    expect(orbitKey(s, ' ', BRIDGE_ORBIT)).toBeNull()
    // no pitch axis: up and down are left to the page (the constellation uses them to move between people)
    expect(orbitKey(s, 'ArrowUp', CONSTELLATION_SPIN)).toBeNull()
  })
})

describe('pointer helpers', () => {
  it('only claims a touch drag once it is clearly sideways', () => {
    expect(dragAxis(3, 2)).toBeNull()
    expect(dragAxis(20, 4)).toBe('x')
    expect(dragAxis(4, 20)).toBe('y')
    expect(dragAxis(10, 10)).toBe('y') // diagonal: let the page scroll
    expect(dragAxis(5, 0, 4)).toBe('x')
  })

  it('maps a pointer to ndc with y up', () => {
    const rect = { left: 100, top: 50, width: 200, height: 100 }
    expect(toNdc(200, 100, rect)).toEqual([0, 0])
    expect(toNdc(100, 50, rect)).toEqual([-1, 1])
    expect(toNdc(300, 150, rect)).toEqual([1, -1])
    expect(toNdc(9999, -9999, rect)).toEqual([1, 1])
    expect(toNdc(5, 5, { left: 0, top: 0, width: 0, height: 0 })).toEqual([0, 0])
  })

  it('keeps the look-at-cursor turn small', () => {
    const t = parallaxTarget(5, 5)
    expect(Math.abs(t.yaw)).toBeLessThanOrEqual(0.14)
    expect(Math.abs(t.pitch)).toBeLessThanOrEqual(0.08)
    expect(t.yaw).toBeLessThan(BRIDGE_ORBIT.limits.yaw)
  })
})

describe('pulses and waves', () => {
  it('fades a pulse from 1 to 0 over its life', () => {
    expect(pulseStrength(0)).toBe(1)
    expect(pulseStrength(0.45)).toBeGreaterThan(0)
    expect(pulseStrength(0.45)).toBeLessThan(1)
    expect(pulseStrength(0.9)).toBe(0)
    expect(pulseStrength(-1)).toBe(0)
    expect(pulseStrength(Number.NaN)).toBe(0)
  })

  it('sends the wave from the tapped end to the other, then ends', () => {
    expect(wavePosition(0, 'you')).toBe(0)
    expect(wavePosition(0, 'them')).toBe(1)
    const mid = wavePosition(0.5, 'you')!
    expect(mid).toBeGreaterThan(0.3)
    expect(mid).toBeLessThan(1)
    expect(wavePosition(0.5, 'them')).toBeCloseTo(1 - mid)
    expect(wavePosition(1.1, 'you')).toBe(1)
    expect(wavePosition(2, 'you')).toBeNull()
  })
})
