import { lazy, useEffect, useRef, useState } from 'react'
import { careBreath, careGlow } from '../three/depth'
import { BRIDGE_ORBIT } from '../three/interaction'
import { useOnScreen, useReducedMotion } from '../three/support'
import { useOrbitControl } from '../hooks/useOrbitControl'
import { useJugnuVisit } from './Jugnu'
import { Scene3D } from './Scene3D'
import { SceneLoading } from './SceneLoading'

const CareScene = lazy(() => import('../three/CareScene'))

const HEART = 'M50 88C22 68 6 52 6 33 6 19 17 9 30 9c9 0 16 5 20 12 4-7 11-12 20-12 13 0 24 10 24 24 0 19-16 35-44 55Z'

/** Where the fallback's sparkles sit round the heart, in % of the box. */
const SPARKS = [
  [50, 8],
  [80, 28],
  [74, 82],
  [26, 82],
  [20, 28],
] as const

/** SVG version: a halftone heart whose glow follows the same brightness, with sparkles on hover. */
function LanternFallback() {
  return (
    <div className="lantern-fallback" aria-hidden="true">
      <svg width="100" height="96" viewBox="0 0 100 96">
        <defs>
          <pattern id="lantern-dots" width="5" height="5" patternUnits="userSpaceOnUse">
            <circle cx="2.5" cy="2.5" r="1.5" />
          </pattern>
        </defs>
        <path className="lantern-heart" d={HEART} />
        <path className="lantern-dots" d={HEART} fill="url(#lantern-dots)" />
      </svg>
      {SPARKS.map(([x, y], i) => (
        <i key={i} className="lantern-spark" style={{ ['--i' as string]: i, ['--x' as string]: `${x}%`, ['--y' as string]: `${y}%` }} />
      ))}
    </div>
  )
}

/**
 * The care screen's lantern: a heart of halftone dots that breathes slowly and
 * glows brighter the more care notes are open. Pointing at it (or focusing it)
 * brings out sparkles; drag or the arrow keys turn it. A tap, or Jugnu's touch,
 * makes it beat. The count beside it says the same thing in words.
 */
export function CareLantern({ open }: { open: number }) {
  const reduced = useReducedMotion()
  const box = useRef<HTMLDivElement>(null)
  const active = useOnScreen(box)
  const { ctl, setHover } = useOrbitControl(box, { options: BRIDGE_ORBIT, reduced, parallax: true, keyboard: true, cssVars: true })
  const [touched, setTouched] = useState(false)
  const beat = () => {
    setTouched(true)
    if (!reduced)
      box.current?.animate?.({ scale: [1, 1.14, 0.97, 1.09, 1] }, { duration: 950, easing: 'ease-in-out' })
  }
  useEffect(() => {
    if (!touched) return
    setHover('touch')
    const timer = window.setTimeout(() => {
      setHover(null)
      setTouched(false)
    }, 1800)
    return () => window.clearTimeout(timer)
  }, [touched, setHover])
  useJugnuVisit('.care-lantern', active, beat)
  const n = Math.max(0, Math.floor(open))
  return (
    <div
      ref={box}
      className="care-lantern"
      data-cursor="Turn"
      data-touched={touched ? 'true' : undefined}
      data-clear={n === 0 ? 'true' : undefined}
      role="group"
      tabIndex={0}
      aria-label={`Care lantern, ${n === 0 ? 'resting: nothing to follow up' : `glowing for ${n} open ${n === 1 ? 'note' : 'notes'}`}. Drag or use the arrow keys to turn it.`}
      style={{ ['--glow' as string]: careGlow(n), ['--breath' as string]: `${careBreath(n)}s` }}
      onClick={() => {
        if (ctl.current.dragged) ctl.current.dragged = false
        else beat()
      }}
      onFocus={() => setHover('focus')}
      onBlur={() => setHover(null)}
    >
      <Scene3D
        fallback={<LanternFallback />}
        loading={<SceneLoading />}
        render={(onLost, dpr) => <CareScene open={n} reduced={reduced} active={active} dpr={dpr} onLost={onLost} control={ctl} />}
      />
    </div>
  )
}
