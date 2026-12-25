import { lazy, useRef, type ReactNode } from 'react'
import { vignetteFor } from '../three/depth'
import { useOnScreen, useReducedMotion } from '../three/support'
import { Scene3D } from './Scene3D'
import { SceneLoading } from './SceneLoading'

const GuideScene = lazy(() => import('../three/GuideScene'))

/**
 * The guide's picture for a step: one canvas for the whole walkthrough that
 * swaps in a small moving scene per step (two orbs talking, your voiceprint,
 * the code tiles, the hold-to-talk orb, memory motes). The step's SVG drawing
 * is the fallback, so nothing is lost without WebGL. Decorative.
 */
export function GuideArt({ step, children }: { step: number; children: ReactNode }) {
  const reduced = useReducedMotion()
  const box = useRef<HTMLDivElement>(null)
  const active = useOnScreen(box)
  const vignette = vignetteFor(step)
  return (
    <div ref={box} className="guide-scene" data-vignette={vignette} aria-hidden="true">
      <Scene3D
        fallback={children}
        loading={<SceneLoading />}
        render={(onLost, dpr) => <GuideScene vignette={vignette} reduced={reduced} active={active} dpr={dpr} onLost={onLost} />}
      />
    </div>
  )
}
