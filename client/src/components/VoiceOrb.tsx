import { lazy, useEffect, useRef } from 'react'
import { SPEAKER_MODES, type OrbMode } from '../three/types'
import { useOnScreen, useReducedMotion } from '../three/support'
import { ORB_SPIN } from '../three/interaction'
import { useOrbitControl } from '../hooks/useOrbitControl'
import { Scene3D } from './Scene3D'

const OrbScene = lazy(() => import('../three/VoiceOrbScene'))

export type { OrbMode }

/** Gradient orb with waves for when WebGL is unavailable or too heavy. Both grow with the level through a CSS variable. */
function FallbackOrb({ mode, getLevel, reduced, rings }: { mode: OrbMode; getLevel?: () => number; reduced: boolean; rings: boolean }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (reduced || !getLevel || typeof requestAnimationFrame !== 'function') return
    let raf = 0
    let smooth = 0
    const loop = () => {
      const v = Math.max(0, Math.min(1, getLevel()))
      smooth += (v - smooth) * (v > smooth ? 0.4 : 0.1)
      ref.current?.style.setProperty('--orb-level', smooth.toFixed(3))
      raf = requestAnimationFrame(loop)
    }
    raf = requestAnimationFrame(loop)
    return () => cancelAnimationFrame(raf)
  }, [getLevel, reduced])
  return (
    <div ref={ref} className={`orb-fallback orb-${mode}`} aria-hidden="true">
      <i className="orb-wave" />
      <i className="orb-wave" />
      <i className="orb-wave" />
      {rings &&SPEAKER_MODES.includes(mode) && (
        <>
          <i className="orb-ring" />
          <i className="orb-ring" />
        </>
      )}
      <span />
    </div>
  )
}

/**
 * The call's voice: a soft 3D orb that breathes when idle, moves with the
 * speaker's level, and swirls while a turn is being translated.
 *
 * It also answers the hand, without ever getting in the way of the button it
 * sits behind: the orb itself takes no pointer events; it listens on its
 * parent (the orb stage), so hovering ripples the surface, a press anywhere on
 * the stage gives a pulse, and a sideways drag that starts outside the button
 * spins it. Arrow keys spin it while the hold button has focus; Space stays
 * with the button.
 */
export function VoiceOrb({
  mode,
  getLevel,
  className = '',
  detail,
  flat = false,
  rings = false,
}: {
  mode: OrbMode
  getLevel?: () => number
  className?: string
  detail?: number
  /** Use the CSS orb even where WebGL works (e.g. a dialog over the call's own orb). */
  flat?: boolean
  /** Soft rings ripple out while the other person speaks. */
  rings?: boolean
}) {
  const reduced = useReducedMotion()
  const box = useRef<HTMLDivElement>(null)
  const active = useOnScreen(box)
  const { ctl, pulse } = useOrbitControl(box, {
    options: ORB_SPIN,
    reduced,
    axes: 'x',
    keyboard: !flat,
    cssVars: true,
    host: 'parent',
    // Presses on the hold button (or any control) are the button's, never a drag.
    ignore: flat ? '*' : 'button, a, input, label, select, textarea, [role="button"]',
  })

  // A press anywhere on the stage, the hold button included, gives a pulse.
  useEffect(() => {
    const host = box.current?.parentElement
    if (!host || flat) return
    const press = (e: PointerEvent) => {
      if (e.button !== 0) return
      pulse('tap')
      const span = box.current?.querySelector<HTMLElement>('.orb-fallback span')
      if (span && !reduced && typeof span.animate === 'function')
        span.animate([{ scale: '1' }, { scale: '1.12' }, { scale: '1' }], { duration: 520, easing: 'cubic-bezier(0.34, 1.56, 0.64, 1)' })
    }
    host.addEventListener('pointerdown', press)
    return () => host.removeEventListener('pointerdown', press)
  }, [flat, pulse, reduced])

  const fallback = <FallbackOrb mode={mode} getLevel={getLevel} reduced={reduced} rings={rings} />
  return (
    <div ref={box} className={`orb ${className}`} data-mode={mode} aria-hidden="true">
      <Scene3D
        fallback={fallback}
        flat={flat}
        anyDevice
        render={(onLost, dpr) => (
          <OrbScene
            mode={mode}
            getLevel={getLevel}
            reduced={reduced}
            active={active}
            detail={detail}
            dpr={dpr}
            onLost={onLost}
            control={flat ? undefined : ctl}
            rings={rings}
          />
        )}
      />
    </div>
  )
}
