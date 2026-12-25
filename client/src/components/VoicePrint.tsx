import { lazy, useEffect, useRef, useState } from 'react'
import { PRINT_BINS, printPath, writeLevel } from '../three/depth'
import { useOnScreen, useReducedMotion } from '../three/support'
import { Scene3D } from './Scene3D'
import { SceneLoading } from './SceneLoading'

const VoiceprintScene = lazy(() => import('../three/VoiceprintScene'))

export type PrintState = 'idle' | 'recording' | 'done'

/** SVG geometry of the fallback ring (viewBox 0 0 100 100). */
export const PRINT_SVG = { c: 50, base: 27, amp: 17 } as const

/**
 * Records levels into the bins while `state` is "recording": a small rAF loop
 * reads the mic level and writes it where the sweep has reached. Entering
 * "idle" or a new recording clears them. Returns the bins (stable).
 */
export function usePrintBins(state: PrintState, progress: number, getLevel: () => number, onFrame?: (bins: Float32Array) => void) {
  const [bins] = useState(() => new Float32Array(PRINT_BINS))
  const at = useRef(0)
  const prog = useRef(progress)
  prog.current = progress
  const frame = useRef(onFrame)
  frame.current = onFrame
  const level = useRef(getLevel)
  level.current = getLevel

  useEffect(() => {
    if (state === 'done') return
    bins.fill(0)
    at.current = 0
    frame.current?.(bins)
    if (state !== 'recording' || typeof requestAnimationFrame !== 'function') return
    let raf = 0
    const loop = () => {
      at.current = writeLevel(bins, at.current, prog.current, level.current())
      frame.current?.(bins)
      raf = requestAnimationFrame(loop)
    }
    raf = requestAnimationFrame(loop)
    return () => cancelAnimationFrame(raf)
  }, [state, bins])

  // Without rAF (tests, old browsers) the sweep still advances with each progress update.
  useEffect(() => {
    if (state !== 'recording' || typeof requestAnimationFrame === 'function') return
    at.current = writeLevel(bins, at.current, progress, level.current())
    frame.current?.(bins)
  }, [state, progress, bins])

  return bins
}

/**
 * Your voice as a shape: while you record the 12 s sample, a ring of halftone
 * spokes grows round the button, each one as loud as you were at that moment;
 * when the take is done it sets into a solid "your voice" ring that turns
 * slowly. Decorative: the countdown and the "recorded" line say the same.
 */
export function VoicePrint({ state, progress, getLevel }: { state: PrintState; progress: number; getLevel: () => number }) {
  const reduced = useReducedMotion()
  const box = useRef<HTMLDivElement>(null)
  const path = useRef<SVGPathElement>(null)
  const active = useOnScreen(box)
  const last = useRef(0)
  const bins = usePrintBins(state, progress, getLevel, (b) => {
    // the SVG ring redraws at most ~20 times a second
    const now = typeof performance !== 'undefined' ? performance.now() : 0
    if (state === 'recording' && now - last.current < 50) return
    last.current = now
    path.current?.setAttribute('d', printPath(b, PRINT_SVG.c, PRINT_SVG.c, PRINT_SVG.base, PRINT_SVG.amp))
  })
  const p = Math.max(0, Math.min(1, progress))

  const fallback = (
    <svg className="print-fallback" width="100" height="100" viewBox="0 0 100 100" aria-hidden="true">
      <defs>
        <pattern id="print-dots" width="3.2" height="3.2" patternUnits="userSpaceOnUse">
          <circle cx="1.6" cy="1.6" r="0.75" />
        </pattern>
      </defs>
      <circle className="print-base" cx="50" cy="50" r={PRINT_SVG.base} />
      <path ref={path} className="print-shape" d={printPath(bins, PRINT_SVG.c, PRINT_SVG.c, PRINT_SVG.base, PRINT_SVG.amp)} />
      <path className="print-dots" d={printPath(bins, PRINT_SVG.c, PRINT_SVG.c, PRINT_SVG.base, PRINT_SVG.amp)} fill="url(#print-dots)" />
    </svg>
  )

  return (
    <div ref={box} className="voiceprint" data-state={state} aria-hidden="true">
      <Scene3D
        fallback={fallback}
        loading={<SceneLoading />}
        render={(onLost, dpr) => (
          <VoiceprintScene state={state} bins={bins} sweep={p} reduced={reduced} active={active} dpr={dpr} onLost={onLost} />
        )}
      />
    </div>
  )
}
