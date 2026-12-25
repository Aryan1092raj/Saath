/**
 * Layout math for the family constellation: you in the middle, family on one
 * or two tilted orbits around you. Pure functions, shared by the WebGL scene
 * and its SVG fallback, so both put people in the same places.
 */

export type Vec3 = [number, number, number]

/** Most orbiting members drawn; the rest are summed up as "+N". */
export const MAX_ORBITERS = 8

/** Inner orbit holds up to this many before a second orbit opens. */
const INNER_MAX = 5

export const RING_RADIUS: readonly [number, number] = [1.3, 1.95]
const RING_SPEED: readonly [number, number] = [0.12, -0.075]
const RING_TILT: readonly [number, number] = [0.42, 0.26]

export interface Slot {
  /** Position in the family list. */
  index: number
  ring: 0 | 1
  radius: number
  /** Starting angle on the orbit, in radians. */
  phase: number
  /** Radians per second; the outer orbit turns the other way. */
  speed: number
  /** Orbit tilt toward the viewer, in radians. */
  tilt: number
}

export interface Layout {
  slots: Slot[]
  /** Members not drawn because there are more than MAX_ORBITERS. */
  overflow: number
}

/** How many sit on the inner orbit for n drawn members. */
export function innerCount(n: number): number {
  return n <= INNER_MAX ? n : Math.ceil(n / 2)
}

/**
 * Splits `count` members over the orbits and spaces each orbit evenly. The
 * outer orbit is offset by half a step so nobody hides behind someone else.
 */
export function constellationLayout(count: number, max: number = MAX_ORBITERS): Layout {
  const total = Math.max(0, Math.floor(Number.isFinite(count) ? count : 0))
  const n = Math.min(total, Math.max(0, max))
  const inner = innerCount(n)
  const outer = n - inner
  const slots: Slot[] = []
  for (let i = 0; i < n; i++) {
    const ring: 0 | 1 = i < inner ? 0 : 1
    const k = ring === 0 ? i : i - inner
    const m = ring === 0 ? inner : outer
    const step = (Math.PI * 2) / m
    slots.push({
      index: i,
      ring,
      radius: RING_RADIUS[ring],
      phase: -Math.PI / 2 + k * step + (ring === 1 ? step / 2 : 0),
      speed: RING_SPEED[ring],
      tilt: RING_TILT[ring],
    })
  }
  return { slots, overflow: total - n }
}

/**
 * Where a member is at time t (seconds): a circle in XZ, tilted about X toward
 * the camera. `spin` (radians) is extra turn from a drag, the same for every orbit.
 */
export function orbitPoint(slot: Slot, t: number, spin = 0): Vec3 {
  const a = slot.phase + t * slot.speed + spin
  const x = Math.cos(a) * slot.radius
  const z = Math.sin(a) * slot.radius
  return [x, -z * Math.sin(slot.tilt), z * Math.cos(slot.tilt)]
}

/**
 * Flat projection for the SVG fallback. Nearer members (positive z) are drawn
 * a little larger, like the perspective camera does.
 */
export function project(p: Vec3, scale: number, cx: number, cy: number): { x: number; y: number; depth: number } {
  const depth = 1 + p[2] * 0.14
  return { x: +(cx + p[0] * scale).toFixed(2), y: +(cy - p[1] * scale).toFixed(2), depth: +depth.toFixed(3) }
}

/**
 * Halftone dots along a thread from a to b (2D). Dots are largest mid-way and
 * shrink toward both ends, where the orbs sit; ends themselves are left clear.
 */
export function threadDots(
  a: { x: number; y: number },
  b: { x: number; y: number },
  spacing: number,
  maxR: number,
): { x: number; y: number; r: number }[] {
  const len = Math.hypot(b.x - a.x, b.y - a.y)
  const n = Math.max(3, Math.round(len / Math.max(spacing, 0.001)))
  const out: { x: number; y: number; r: number }[] = []
  for (let i = 1; i < n; i++) {
    const t = i / n
    const r = maxR * (0.35 + 0.65 * Math.sin(Math.PI * t))
    out.push({ x: +(a.x + (b.x - a.x) * t).toFixed(2), y: +(a.y + (b.y - a.y) * t).toFixed(2), r: +r.toFixed(2) })
  }
  return out
}
