import { useCallback, type RefCallback } from 'react'
import { prefersReducedMotion } from '../three/support'
import { frameLoop } from './frameLoop'

export interface Tilt {
  /** Rotation about X, in degrees (pointer low = tips toward you). */
  rx: number
  /** Rotation about Y, in degrees. */
  ry: number
  /** Pointer position across the element, -1..1. */
  px: number
  py: number
}

const clamp1 = (v: number) => Math.max(-1, Math.min(1, v))

/** Tilt for a pointer at (x, y) over an element's box, at most `max` degrees each way. */
export function tiltFor(x: number, y: number, rect: { left: number; top: number; width: number; height: number }, max = 5): Tilt {
  const px = rect.width > 0 ? clamp1(((x - rect.left) / rect.width) * 2 - 1) : 0
  const py = rect.height > 0 ? clamp1(((y - rect.top) / rect.height) * 2 - 1) : 0
  const r = (v: number) => Math.round(v * 100) / 100 || 0
  return { rx: r(-py * max), ry: r(px * max), px: r(px), py: r(py) }
}

/** Only for a mouse or trackpad, and only when motion is welcome. */
export function canTilt(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
  if (prefersReducedMotion()) return false
  return window.matchMedia('(hover: hover) and (pointer: fine)')?.matches === true
}

function apply(el: HTMLElement, t: Tilt) {
  el.style.setProperty('--tilt-x', `${t.rx}deg`)
  el.style.setProperty('--tilt-y', `${t.ry}deg`)
  el.style.setProperty('--px', String(t.px))
  el.style.setProperty('--py', String(t.py))
}

const REST: Tilt = { rx: 0, ry: 0, px: 0, py: 0 }

/**
 * Gives an element a slight 3D tilt toward the pointer, and exposes the
 * pointer position as --px/--py so inner layers can drift for parallax.
 * CSS does the drawing (.tilt); this only writes four custom properties, at
 * most once a frame, on the shared frame loop. Does nothing on touch screens or with reduced motion.
 */
export function useTilt<T extends HTMLElement>(max = 5): RefCallback<T> {
  return useCallback(
    (el: T | null) => {
      if (!el || !canTilt()) return
      // Runs on the app's shared frame loop, with the cursor, magnets and card tilt.
      const loop = frameLoop()
      let last: PointerEvent | null = null
      const frame = () => {
        if (last) apply(el, tiltFor(last.clientX, last.clientY, el.getBoundingClientRect(), max))
        return false
      }
      const move = (e: PointerEvent) => {
        if (e.pointerType !== 'mouse' && e.pointerType !== 'pen') return
        last = e
        el.dataset.tilt = 'on'
        loop.add(frame)
      }
      const leave = () => {
        last = null
        loop.remove(frame)
        delete el.dataset.tilt
        apply(el, REST)
      }
      el.addEventListener('pointermove', move)
      el.addEventListener('pointerleave', leave)
      return () => {
        el.removeEventListener('pointermove', move)
        el.removeEventListener('pointerleave', leave)
        loop.remove(frame)
      }
    },
    [max],
  )
}
