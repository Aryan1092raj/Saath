/**
 * Pointer and keyboard math for the interactive scenes (bridge, voice orb,
 * constellation) and their CSS/SVG fallbacks. Pure functions, no DOM and no
 * three.js, so the wrappers can use them without loading the 3D chunk.
 */

export interface OrbitState {
  /** Rotation about the vertical axis, radians. */
  yaw: number
  /** Rotation about the horizontal axis, radians. */
  pitch: number
  /** Angular velocity, radians per second. */
  vYaw: number
  vPitch: number
  dragging: boolean
}

export interface OrbitOptions {
  /** Largest turn each way, radians. Infinity for a free spin. */
  limits: { yaw: number; pitch: number }
  /** Radians per pixel of drag. */
  sensitivity: number
  /** How fast a released spin slows, per second (higher stops sooner). */
  damping: number
  /** Pull back toward the target once released, per second squared. 0 keeps the angle. */
  spring: number
  /** Radians per arrow key press. */
  keyStep: number
}

export const BRIDGE_ORBIT: OrbitOptions = {
  limits: { yaw: 0.6, pitch: 0.32 },
  sensitivity: 0.006,
  damping: 7,
  spring: 38,
  keyStep: 0.15,
}

export const ORB_SPIN: OrbitOptions = {
  limits: { yaw: Infinity, pitch: 0.4 },
  sensitivity: 0.012,
  damping: 1.6,
  spring: 0,
  keyStep: 0.4,
}

export const CONSTELLATION_SPIN: OrbitOptions = {
  limits: { yaw: Infinity, pitch: 0 },
  sensitivity: 0.008,
  damping: 2.2,
  spring: 0,
  keyStep: 0.35,
}

export const ORBIT_REST: OrbitState = { yaw: 0, pitch: 0, vYaw: 0, vPitch: 0, dragging: false }

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v))
const within = (v: number, limit: number) => (Number.isFinite(limit) ? clamp(v, -limit, limit) : v)

/** Starts a drag: any spin left over from before stops under the finger. */
export function orbitGrab(s: OrbitState): OrbitState {
  return { ...s, vYaw: 0, vPitch: 0, dragging: true }
}

/**
 * Moves by a drag of (dx, dy) pixels over dt seconds. The angle stops at the
 * limits; the velocity is kept (smoothed) so a flick carries on after release.
 */
export function orbitDrag(s: OrbitState, dx: number, dy: number, dt: number, o: OrbitOptions): OrbitState {
  const yaw = within(s.yaw + dx * o.sensitivity, o.limits.yaw)
  const pitch = within(s.pitch + dy * o.sensitivity, o.limits.pitch)
  const step = Math.max(dt, 1 / 240)
  const blend = 0.6
  return {
    yaw,
    pitch,
    vYaw: s.vYaw * (1 - blend) + ((yaw - s.yaw) / step) * blend,
    vPitch: s.vPitch * (1 - blend) + ((pitch - s.pitch) / step) * blend,
    dragging: true,
  }
}

/** Lets go. The speed is capped so one wild flick can't spin forever. */
export function orbitRelease(s: OrbitState, maxSpeed = 12): OrbitState {
  return { ...s, dragging: false, vYaw: clamp(s.vYaw, -maxSpeed, maxSpeed), vPitch: clamp(s.vPitch, -maxSpeed, maxSpeed) }
}

/**
 * Advances a released orbit by dt seconds: a damped spring toward `target`
 * (the cursor parallax, or rest), or a plain coasting spin when spring is 0.
 * While dragging nothing moves on its own. With `instant` (reduced motion) it
 * lands on the target at once.
 */
export function orbitStep(
  s: OrbitState,
  dt: number,
  o: OrbitOptions,
  target: { yaw: number; pitch: number } = { yaw: 0, pitch: 0 },
  instant = false,
): OrbitState {
  if (s.dragging) return s
  if (instant) {
    return o.spring > 0
      ? { yaw: within(target.yaw, o.limits.yaw), pitch: within(target.pitch, o.limits.pitch), vYaw: 0, vPitch: 0, dragging: false }
      : { ...s, vYaw: 0, vPitch: 0 }
  }
  const h = clamp(dt, 0, 0.05)
  const axis = (x: number, v: number, goal: number, limit: number): [number, number] => {
    const a = -o.spring * (x - goal) - o.damping * v
    const nv = v + a * h
    let nx = x + nv * h
    if (Number.isFinite(limit) && Math.abs(nx) > limit) {
      nx = clamp(nx, -limit, limit)
      return [nx, 0]
    }
    return [nx, nv]
  }
  const [yaw, vYaw] = axis(s.yaw, s.vYaw, o.spring > 0 ? target.yaw : s.yaw, o.limits.yaw)
  const [pitch, vPitch] = axis(s.pitch, s.vPitch, o.spring > 0 ? target.pitch : s.pitch, o.limits.pitch)
  return { yaw, pitch, vYaw, vPitch, dragging: false }
}

/** True once a released orbit has settled on its target (nothing left to animate). */
export function orbitSettled(s: OrbitState, o: OrbitOptions, target = { yaw: 0, pitch: 0 }, eps = 0.0015): boolean {
  if (s.dragging) return false
  const slow = Math.abs(s.vYaw) < eps * 4 && Math.abs(s.vPitch) < eps * 4
  if (o.spring === 0) return slow
  return slow && Math.abs(s.yaw - target.yaw) < eps && Math.abs(s.pitch - target.pitch) < eps
}

/**
 * Arrow keys turn by one step (Home goes back to rest). Returns null for any
 * other key, so the caller leaves the event alone.
 */
export function orbitKey(s: OrbitState, key: string, o: OrbitOptions): OrbitState | null {
  const turn = (dy: number, dp: number): OrbitState => ({
    yaw: within(s.yaw + dy, o.limits.yaw),
    pitch: within(s.pitch + dp, o.limits.pitch),
    vYaw: 0,
    vPitch: 0,
    dragging: false,
  })
  switch (key) {
    case 'ArrowLeft':
      return turn(-o.keyStep, 0)
    case 'ArrowRight':
      return turn(o.keyStep, 0)
    case 'ArrowUp':
      return o.limits.pitch > 0 ? turn(0, -o.keyStep) : null
    case 'ArrowDown':
      return o.limits.pitch > 0 ? turn(0, o.keyStep) : null
    case 'Home':
      return { ...ORBIT_REST }
    default:
      return null
  }
}

/**
 * For touch: decide once the finger has moved far enough whether this is a
 * sideways drag (ours) or a vertical scroll (the page's). null = not yet.
 */
export function dragAxis(dx: number, dy: number, threshold = 8): 'x' | 'y' | null {
  if (Math.hypot(dx, dy) < threshold) return null
  return Math.abs(dx) > Math.abs(dy) * 1.2 ? 'x' : 'y'
}

/** Pointer position over a box as normalised device coordinates: -1..1, y up. */
export function toNdc(x: number, y: number, rect: { left: number; top: number; width: number; height: number }): [number, number] {
  const nx = rect.width > 0 ? ((x - rect.left) / rect.width) * 2 - 1 : 0
  const ny = rect.height > 0 ? -(((y - rect.top) / rect.height) * 2 - 1) : 0
  return [clamp(nx, -1, 1) || 0, clamp(ny, -1, 1) || 0]
}

/** Gentle look-at-cursor turn for a pointer at ndc (x, y): small, inside the limits. */
export function parallaxTarget(nx: number, ny: number, amount = { yaw: 0.14, pitch: 0.08 }): { yaw: number; pitch: number } {
  return { yaw: clamp(nx, -1, 1) * amount.yaw, pitch: -clamp(ny, -1, 1) * amount.pitch }
}

/** How long a tap pulse lasts, in seconds, and how its strength fades (1 → 0). */
export const PULSE_SECONDS = 0.9

export function pulseStrength(age: number, life = PULSE_SECONDS): number {
  if (!(age >= 0) || age >= life) return 0
  const k = 1 - age / life
  return k * k
}

/** Where a wave sent along the ribbon is (0 = your end, 1 = theirs), or null once it has arrived and faded. */
export const WAVE_SECONDS = 1.1

export function wavePosition(age: number, from: 'you' | 'them', life = WAVE_SECONDS): number | null {
  if (!(age >= 0) || age > life * 1.25) return null
  const p = Math.min(1, age / life)
  const eased = 1 - Math.pow(1 - p, 2)
  return from === 'you' ? eased : 1 - eased
}
