import { lazy, useRef, useState } from 'react'
import type { LetterPose } from '../three/depth'
import { BRIDGE_ORBIT } from '../three/interaction'
import { useOnScreen, useReducedMotion } from '../three/support'
import { useOrbitControl } from '../hooks/useOrbitControl'
import { useJugnuVisit } from './Jugnu'
import { Scene3D } from './Scene3D'
import { SceneLoading } from './SceneLoading'

const LetterScene = lazy(() => import('../three/LetterScene'))

const SAY: Record<LetterPose, string> = {
  rest: 'a sealed envelope',
  open: 'an open letter',
  sealing: 'the letter folding into its envelope',
  sent: 'the envelope flying off',
}

/** CSS 3D version: a sheet with four flaps that fold over it, then it flies off. */
function EnvelopeFallback({ pose, written }: { pose: LetterPose; written: number }) {
  return (
    <div className="env-fallback" aria-hidden="true" data-pose={pose} style={{ ['--written' as string]: written.toFixed(3) }}>
      <div className="env-turn">
        <span className="env-body">
          <i />
          <i />
          <i />
          <i />
        </span>
        <span className="env-flap env-l" />
        <span className="env-flap env-r" />
        <span className="env-flap env-b" />
        <span className="env-flap env-t">
          <span className="env-seal" />
        </span>
      </div>
    </div>
  )
}

/**
 * The letters screen's paper: a sheet that fills with lines while you speak,
 * folds into an envelope and flies off when sent, and unfolds when you open a
 * letter. A sealed envelope opens and closes on a click, Enter or Space. Drag or
 * use the arrow keys to tilt it; the screen's own text says
 * everything it shows.
 */
export function LetterEnvelope({ pose, written = 0 }: { pose: LetterPose; written?: number }) {
  const reduced = useReducedMotion()
  const box = useRef<HTMLDivElement>(null)
  const active = useOnScreen(box)
  const { ctl } = useOrbitControl(box, { options: BRIDGE_ORBIT, reduced, parallax: true, keyboard: true, cssVars: true })
  const [peek, setPeek] = useState(false)
  const canOpen = pose === 'rest'
  if (peek && !canOpen) setPeek(false)
  const shown: LetterPose = canOpen && peek ? 'open' : pose
  const toggle = () => setPeek((p) => !p)
  useJugnuVisit('.letter-scene', active && canOpen && !peek, () => setPeek(true))
  const w = Math.max(0, Math.min(1, written))
  return (
    <div
      ref={box}
      className="letter-scene"
      data-pose={shown}
      data-cursor={canOpen ? (peek ? 'Close' : 'Open') : 'Tilt'}
      role={canOpen ? 'button' : 'group'}
      tabIndex={0}
      aria-label={`Picture of ${SAY[shown]}. ${canOpen ? `Press to ${peek ? 'close' : 'open'} it. ` : ''}Drag or use the arrow keys to tilt it.`}
      onClick={
        canOpen
          ? () => {
              if (ctl.current.dragged) ctl.current.dragged = false
              else toggle()
            }
          : undefined
      }
      onKeyDown={
        canOpen
          ? (e) => {
              if ((e.key !== 'Enter' && e.key !== ' ') || e.repeat) return
              e.preventDefault()
              toggle()
            }
          : undefined
      }
    >
      <Scene3D
        fallback={<EnvelopeFallback pose={shown} written={w} />}
        loading={<SceneLoading />}
        render={(onLost, dpr) => (
          <LetterScene pose={shown} written={w} reduced={reduced} active={active} dpr={dpr} onLost={onLost} control={ctl} />
        )}
      />
    </div>
  )
}
