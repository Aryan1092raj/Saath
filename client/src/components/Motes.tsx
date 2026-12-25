import { lazy, useMemo, useRef } from 'react'
import { useOnScreen, useReducedMotion } from '../three/support'
import { Scene3D } from './Scene3D'

const MotesScene = lazy(() => import('../three/MotesScene'))

export interface BurstDot {
  /** Direction, in degrees. */
  angle: number
  /** How far it flies, in px. */
  dist: number
  /** Diameter, in px. */
  size: number
  /** Start delay, in ms. */
  delay: number
  them: boolean
}

/**
 * Evenly spread burst for the CSS fallback, with a little deterministic jitter
 * so it never looks like a clock face.
 */
export function burstDots(n: number, reach = 120): BurstDot[] {
  return Array.from({ length: Math.max(0, n) }, (_, i) => {
    const j = ((i * 37) % 11) / 11
    return {
      angle: +((360 / n) * i + j * 14).toFixed(1),
      dist: Math.round(reach * (0.55 + 0.45 * j)),
      size: 4 + ((i * 5) % 4) * 2,
      delay: (i % 4) * 30,
      them: i % 2 === 1,
    }
  })
}

/** CSS version of the burst: a ring of dots flies out once, then it is done. */
function BurstFallback() {
  const dots = useMemo(() => burstDots(18), [])
  return (
    <div className="burst-fallback">
      {dots.map((d, i) => (
        <i
          key={i}
          className={d.them ? 'them' : undefined}
          style={{
            ['--a' as string]: `${d.angle}deg`,
            ['--dist' as string]: `${d.dist}px`,
            ['--sz' as string]: `${d.size}px`,
            ['--delay' as string]: `${d.delay}ms`,
          }}
        />
      ))}
    </div>
  )
}

/**
 * Small ember dots drifting up behind the call memory. With `burst`, they open
 * with one celebratory burst of halftone dots. Purely decorative. `flat`
 * keeps it to the CSS burst, when another scene on the page has the canvas.
 */
export function Motes({ burst = false, flat = false }: { burst?: boolean; flat?: boolean }) {
  const reduced = useReducedMotion()
  const box = useRef<HTMLDivElement>(null)
  const active = useOnScreen(box)
  const fallback = burst && !reduced ? <BurstFallback /> : null
  return (
    <div className={`motes${burst ? ' motes-burst' : ''}`} ref={box} aria-hidden="true">
      <Scene3D
        fallback={fallback}
        flat={flat}
        render={(onLost, dpr) => (
          <MotesScene reduced={reduced} active={active} dpr={dpr} burst={burst} onLost={onLost} />
        )}
      />
    </div>
  )
}
