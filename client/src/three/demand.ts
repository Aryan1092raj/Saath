import { useEffect, useRef, type RefObject } from 'react'
import { useThree } from '@react-three/fiber'
import type { OrbitControl } from '../hooks/useOrbitControl'
import { isLowEnd, isPhoneLike } from './support'

/** Frame rate for moving scenes: 30 on phones and low-end devices, 60 elsewhere. */
export function motionFps(): number {
  return isPhoneLike() || isLowEnd() ? 30 : 60
}

/** Slow ambient motion (breathing, drifting) never needs more than this. */
export const AMBIENT_FPS = 30

/**
 * Drives a canvas whose frameloop is "demand". `wants()` is read on every
 * animation frame and says how fast to render right now: 0 when the scene is
 * still (the loop stops, nothing is drawn), AMBIENT_FPS for slow breathing, or
 * motionFps() during a transition or a drag. Returns `kick`, which restarts the
 * loop after a prop change or a pointer event.
 *
 * Also wires an orbit control, so drags and arrow keys wake the scene.
 */
export function useDemandLoop(active: boolean, wants: () => number, control?: RefObject<OrbitControl>) {
  const invalidate = useThree((s) => s.invalidate)
  const want = useRef(wants)
  want.current = wants
  const kick = useRef<() => void>(() => invalidate())

  useEffect(() => {
    if (!active || typeof requestAnimationFrame !== 'function') {
      kick.current = () => invalidate()
      return
    }
    let raf = 0
    let last = 0
    const tick = (ms: number) => {
      const fps = want.current()
      if (fps <= 0) {
        raf = 0
        invalidate() // one more frame lands the final pose
        return
      }
      if (ms - last >= 1000 / fps - 2) {
        last = ms
        invalidate()
      }
      raf = requestAnimationFrame(tick)
    }
    kick.current = () => {
      invalidate()
      if (!raf) raf = requestAnimationFrame(tick)
    }
    kick.current()
    return () => {
      cancelAnimationFrame(raf)
      raf = 0
      kick.current = () => invalidate()
    }
  }, [active, invalidate])

  useEffect(() => {
    const c = control?.current
    if (!c) return
    const wake = () => kick.current()
    c.invalidate = wake
    return () => {
      if (c.invalidate === wake) c.invalidate = null
    }
  }, [control])

  return kick
}

/** Frameloop for the screen scenes: "demand" while on screen (the loop above decides), otherwise never. */
export function demandFrameloop(active: boolean): 'never' | 'demand' {
  return active ? 'demand' : 'never'
}
