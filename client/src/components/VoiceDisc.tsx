import { lazy, useRef } from 'react'
import { useOnScreen, useReducedMotion } from '../three/support'
import { Scene3D } from './Scene3D'

const DiscScene = lazy(() => import('../three/DiscScene'))

/** CSS 3D record: a tilted halftone disc and a ring of pulsing bars. */
function DiscFallback({ mine }: { mine: boolean }) {
  return (
    <span className={`note-disc${mine ? ' mine' : ''}`} aria-hidden="true">
      <span className="note-disc-plate">
        <span className="note-disc-label" />
      </span>
      <span className="note-disc-ring">
        {Array.from({ length: 12 }, (_, i) => (
          <i key={i} style={{ ['--i' as string]: i }} />
        ))}
      </span>
    </span>
  )
}

/**
 * The playing voice note as a small record that spins, with halftone grooves
 * and a ring of bars. WebGL where it can (only one note plays at a time, so
 * one small canvas), the CSS record otherwise. Decorative; the Stop button says
 * what is playing.
 */
export function VoiceDisc({ mine }: { mine: boolean }) {
  const reduced = useReducedMotion()
  const box = useRef<HTMLSpanElement>(null)
  const active = useOnScreen(box)
  return (
    <span ref={box} className={`voice-disc${mine ? ' mine' : ''}`} aria-hidden="true">
      <Scene3D
        fallback={<DiscFallback mine={mine} />}
        render={(onLost, dpr) => <DiscScene mine={mine} reduced={reduced} active={active} dpr={dpr} onLost={onLost} />}
      />
    </span>
  )
}
