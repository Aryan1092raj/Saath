/** Damped springs for the pointer effects. Pure, so they test without a DOM. */

export interface SpringConfig {
  /** Pull toward the target (N/m). Higher is snappier. */
  stiffness: number
  /** Resistance to motion. Critical damping is 2 * sqrt(stiffness * mass). */
  damping: number
  mass?: number
}

export interface Spring {
  x: number
  v: number
}

export const SPRINGS = {
  /** The cursor ring: trails the dot, settles without wobble. */
  ring: { stiffness: 420, damping: 34 },
  /** Magnetic buttons: a little overshoot when they snap back. */
  magnet: { stiffness: 220, damping: 16 },
  /** Card tilt: soft, no overshoot. */
  tilt: { stiffness: 170, damping: 24 },
} satisfies Record<string, SpringConfig>

const STEP = 1 / 120

/**
 * Advances a spring toward `target` by `dt` seconds (semi-implicit Euler in
 * steps of at most 1/120 s, so it stays stable on slow frames).
 */
export function stepSpring(s: Spring, target: number, cfg: SpringConfig, dt: number): Spring {
  const m = cfg.mass ?? 1
  let { x, v } = s
  let left = Math.max(0, dt)
  while (left > 1e-9) {
    const h = Math.min(STEP, left)
    const a = (-cfg.stiffness * (x - target) - cfg.damping * v) / m
    v += a * h
    x += v * h
    left -= h
  }
  return { x, v }
}

/** Close enough to rest that drawing another frame would not show. */
export function isSettled(s: Spring, target: number, eps = 0.01): boolean {
  return Math.abs(s.x - target) < eps && Math.abs(s.v) < eps * 10
}

/** Frame-rate independent ease toward a target: the share of the gap closed in `dt`. */
export function follow(rate: number, dt: number): number {
  return 1 - Math.exp(-rate * Math.max(0, dt))
}
