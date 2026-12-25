import { useEffect, useRef, useState } from 'react'
import { prefersReducedMotion } from '../three/support'

/** Ease-out cubic: fast start, gentle landing. */
export function easeOutCubic(x: number): number {
  const t = Math.min(1, Math.max(0, x))
  return 1 - Math.pow(1 - t, 3)
}

/** The number shown `elapsed` ms into a count from `from` to `to`. */
export function countAt(from: number, to: number, elapsed: number, duration: number): number {
  if (duration <= 0) return to
  return Math.round(from + (to - from) * easeOutCubic(elapsed / duration))
}

/**
 * Counts up to `target` when it first appears or changes (e.g. the streak
 * number). Shows the target straight away when motion is reduced or there is
 * no requestAnimationFrame.
 */
export function useCountUp(target: number, duration = 700): number {
  const instant = () => prefersReducedMotion() || typeof requestAnimationFrame !== 'function'
  const [value, setValue] = useState(() => (instant() ? target : 0))
  const shown = useRef(value)
  shown.current = value

  useEffect(() => {
    if (instant() || shown.current === target) {
      setValue(target)
      return
    }
    const from = shown.current
    const start = performance.now()
    let raf = requestAnimationFrame(function tick(now) {
      const v = countAt(from, target, now - start, duration)
      setValue(v)
      if (now - start < duration) raf = requestAnimationFrame(tick)
    })
    return () => cancelAnimationFrame(raf)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target, duration])

  return value
}
