import type { CSSProperties } from 'react'

export interface Dot {
  x: number
  y: number
  r: number
}

interface RibbonSpec {
  from: [number, number]
  ctrl: [number, number]
  to: [number, number]
  /** Dots along the ribbon. */
  cols: number
  /** Dots across the ribbon (odd numbers keep a centre line). */
  rows: number
  /** Half-width of the ribbon at its widest. */
  width: number
  /** Largest dot radius, on the centre line. */
  maxR: number
}

/**
 * Dots of a halftone ribbon that follows a quadratic curve. Dots are largest on
 * the centre line and shrink to nothing at the edges; the ribbon narrows at its
 * two ends, where it meets the orbs. The 3D bridge uses the same idea in a shader.
 */
export function ribbonDots({ from, ctrl, to, cols, rows, width, maxR }: RibbonSpec): Dot[] {
  const dots: Dot[] = []
  for (let c = 0; c < cols; c++) {
    const t = cols === 1 ? 0.5 : c / (cols - 1)
    const it = 1 - t
    const px = it * it * from[0] + 2 * it * t * ctrl[0] + t * t * to[0]
    const py = it * it * from[1] + 2 * it * t * ctrl[1] + t * t * to[1]
    const dx = 2 * it * (ctrl[0] - from[0]) + 2 * t * (to[0] - ctrl[0])
    const dy = 2 * it * (ctrl[1] - from[1]) + 2 * t * (to[1] - ctrl[1])
    const len = Math.hypot(dx, dy) || 1
    const nx = -dy / len
    const ny = dx / len
    const mid = Math.sin(Math.PI * t)
    const w = width * (0.3 + 0.7 * mid)
    for (let k = 0; k < rows; k++) {
      const j = rows === 1 ? 0 : (k / (rows - 1)) * 2 - 1
      const r = maxR * Math.pow(1 - Math.abs(j), 0.85) * (0.45 + 0.55 * mid)
      if (r < 0.35) continue
      dots.push({ x: +(px + nx * j * w).toFixed(2), y: +(py + ny * j * w).toFixed(2), r: +r.toFixed(2) })
    }
  }
  return dots
}

/** The 4-point sparkle from the Ember look. Filled with the current colour. */
export function Sparkle({ size = 14, className = '', style }: { size?: number; className?: string; style?: CSSProperties }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      className={`sparkle ${className}`}
      style={style}
      aria-hidden="true"
      focusable="false"
    >
      <path d="M12 0C12.9 7.6 16.4 11.1 24 12 16.4 12.9 12.9 16.4 12 24 11.1 16.4 7.6 12.9 0 12 7.6 11.1 11.1 7.6 12 0Z" fill="currentColor" />
    </svg>
  )
}

/** The page backdrop now lives in Backdrop.tsx (canvas); re-exported so the App mount stays the same. */
export { Backdrop } from './Backdrop'
