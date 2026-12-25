import { useEffect, useMemo, useRef, type RefObject } from 'react'
import {
  ORBIT_REST,
  dragAxis,
  orbitDrag,
  orbitGrab,
  orbitKey,
  orbitRelease,
  orbitSettled,
  orbitStep,
  parallaxTarget,
  toNdc,
  type OrbitOptions,
  type OrbitState,
} from '../three/interaction'

export interface Pulse {
  id: string
  /** performance.now() / 1000 when it started. */
  at: number
}

/**
 * Shared, mutable interaction state. The wrapper writes it from DOM events and
 * the 3D scene reads it every frame, so pointer moves never re-render React.
 */
export interface OrbitControl {
  orbit: OrbitState
  /** Pointer over the element, as ndc (-1..1, y up). */
  pointer: { x: number; y: number; inside: boolean }
  /** What the pointer (or focus) is on, e.g. 'you' / 'them' / a member index. */
  hover: string | null
  pulses: Pulse[]
  /** A scene sets this so a still (reduced motion) scene can be asked for one frame. */
  invalidate: (() => void) | null
  /** True after a drag until the next press, so click handlers can ignore the drag's own click. */
  dragged: boolean
}

export interface OrbitControlOptions {
  options: OrbitOptions
  reduced: boolean
  /** Drag both axes, or only sideways ('x'). Touch always drags sideways only, so the page still scrolls. */
  axes?: 'both' | 'x'
  /** Turn a little toward the cursor while it hovers. */
  parallax?: boolean
  /** Arrow keys turn it (Home resets) while the element or something in it has focus. */
  keyboard?: boolean
  /** Presses that start on elements matching this never start a drag (e.g. the hold-to-talk button). */
  ignore?: string
  /** Write --orbit-yaw / --orbit-pitch (deg) on the element, for CSS fallbacks. */
  cssVars?: boolean
  /** Listen on this element instead of the ref's own (e.g. its parent). */
  host?: 'self' | 'parent'
}

export const PULSE_KEEP_S = 1.6

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now()) / 1000

/** Only a mouse or pen hovers; touch reacts to taps and drags only. */
function hovers(e: PointerEvent) {
  return e.pointerType === 'mouse' || e.pointerType === 'pen'
}

/**
 * Drag-to-turn, look-at-cursor, arrow keys and tap pulses for an interactive
 * scene. Mouse drags start after a few pixels (so a click stays a click); a
 * finger only takes over sideways drags, so vertical swipes still scroll.
 * A small rAF loop runs only while something is moving, then stops.
 */
export function useOrbitControl(ref: RefObject<HTMLElement | null>, o: OrbitControlOptions) {
  const ctl = useRef<OrbitControl>({
    orbit: { ...ORBIT_REST },
    pointer: { x: 0, y: 0, inside: false },
    hover: null,
    pulses: [],
    invalidate: null,
    dragged: false,
  })
  const opts = useRef(o)
  opts.current = o
  const loop = useRef<{ raf: number; last: number; kick: () => void }>({ raf: 0, last: 0, kick: () => undefined })

  useEffect(() => {
    const self = ref.current
    const el = (o.host === 'parent' ? self?.parentElement : self) ?? null
    if (!el || !self) return
    const c = ctl.current
    const L = loop.current
    const hasRaf = typeof requestAnimationFrame === 'function'

    const target = () => {
      const p = opts.current
      return p.parallax && c.pointer.inside && !p.reduced ? parallaxTarget(c.pointer.x, c.pointer.y) : { yaw: 0, pitch: 0 }
    }

    const paint = () => {
      if (opts.current.cssVars) {
        self.style.setProperty('--orbit-yaw', `${((c.orbit.yaw * 180) / Math.PI).toFixed(2)}deg`)
        self.style.setProperty('--orbit-pitch', `${((c.orbit.pitch * 180) / Math.PI).toFixed(2)}deg`)
      }
      c.invalidate?.()
    }

    const frame = (ms: number) => {
      const p = opts.current
      const dt = L.last ? Math.min(0.05, (ms - L.last) / 1000) : 1 / 60
      L.last = ms
      const goal = target()
      c.orbit = orbitStep(c.orbit, dt, p.options, goal, p.reduced)
      const t = now()
      c.pulses = c.pulses.filter((q) => t - q.at < PULSE_KEEP_S)
      paint()
      const busy = c.orbit.dragging || !orbitSettled(c.orbit, p.options, goal) || c.pulses.length > 0
      L.raf = busy && !p.reduced ? requestAnimationFrame(frame) : 0
      if (!L.raf) L.last = 0
    }

    L.kick = () => {
      if (!hasRaf) {
        paint()
        return
      }
      if (opts.current.reduced) {
        // Still frames: land on the result now and draw once.
        c.orbit = orbitStep(c.orbit, 0, opts.current.options, target(), true)
        paint()
        return
      }
      if (!L.raf) L.raf = requestAnimationFrame(frame)
    }

    let press: { id: number; x: number; y: number; lx: number; ly: number; lt: number; touch: boolean; live: boolean } | null = null

    const down = (e: PointerEvent) => {
      if (e.button !== 0) return
      c.dragged = false
      const ign = opts.current.ignore
      if (ign && (e.target as Element | null)?.closest?.(ign)) return
      press = { id: e.pointerId, x: e.clientX, y: e.clientY, lx: e.clientX, ly: e.clientY, lt: e.timeStamp, touch: e.pointerType === 'touch', live: false }
    }

    const move = (e: PointerEvent) => {
      if (hovers(e)) {
        const [x, y] = toNdc(e.clientX, e.clientY, el.getBoundingClientRect())
        c.pointer = { x, y, inside: true }
        if (!press?.live) L.kick()
      }
      if (!press || e.pointerId !== press.id) return
      const dx0 = e.clientX - press.x
      const dy0 = e.clientY - press.y
      if (!press.live) {
        const axis = dragAxis(dx0, dy0, press.touch ? 8 : 4)
        if (axis === null) return
        if (press.touch && axis === 'y') {
          press = null // a scroll: the page has it
          return
        }
        press.live = true
        c.dragged = true
        c.orbit = orbitGrab(c.orbit)
        el.dataset.dragging = 'true'
        try {
          el.setPointerCapture?.(e.pointerId)
        } catch {
          /* pointer already gone */
        }
      }
      const sideways = press.touch || opts.current.axes === 'x'
      const dt = Math.max(0.001, (e.timeStamp - press.lt) / 1000)
      c.orbit = orbitDrag(c.orbit, e.clientX - press.lx, sideways ? 0 : e.clientY - press.ly, dt, opts.current.options)
      press.lx = e.clientX
      press.ly = e.clientY
      press.lt = e.timeStamp
      if (e.cancelable && press.touch) e.preventDefault()
      L.kick()
    }

    const up = (e: PointerEvent) => {
      if (!press || e.pointerId !== press.id) return
      if (press.live) {
        c.orbit = orbitRelease(c.orbit)
        delete el.dataset.dragging
        try {
          el.releasePointerCapture?.(e.pointerId)
        } catch {
          /* already released */
        }
        L.kick()
      }
      press = null
    }

    const leave = (e: PointerEvent) => {
      if (!hovers(e)) return
      c.pointer = { ...c.pointer, inside: false }
      L.kick()
    }

    const key = (e: KeyboardEvent) => {
      if (!opts.current.keyboard || e.altKey || e.ctrlKey || e.metaKey) return
      const next = orbitKey(c.orbit, e.key, opts.current.options)
      if (!next) return
      e.preventDefault()
      // A key press turns at once; the spring then eases any parallax back.
      c.orbit = next
      paint()
      L.kick()
    }

    el.addEventListener('pointerdown', down)
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerup', up)
    el.addEventListener('pointercancel', up)
    el.addEventListener('pointerleave', leave)
    el.addEventListener('keydown', key)
    return () => {
      el.removeEventListener('pointerdown', down)
      el.removeEventListener('pointermove', move)
      el.removeEventListener('pointerup', up)
      el.removeEventListener('pointercancel', up)
      el.removeEventListener('pointerleave', leave)
      el.removeEventListener('keydown', key)
      if (L.raf) cancelAnimationFrame(L.raf)
      L.raf = 0
      L.last = 0
      delete el.dataset.dragging
    }
    // Options are read through opts.current; only the element (and where we listen) matter here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ref, o.host])

  return useMemo(
    () => ({
      ctl,
      /** Start a tap pulse (an orb click, a member pick). */
      pulse(id: string) {
        ctl.current.pulses = [...ctl.current.pulses.filter((p) => now() - p.at < PULSE_KEEP_S), { id, at: now() }]
        loop.current.kick()
      },
      setHover(id: string | null) {
        if (ctl.current.hover === id) return
        ctl.current.hover = id
        loop.current.kick()
        ctl.current.invalidate?.()
      },
      kick() {
        loop.current.kick()
      },
    }),
    [],
  )
}
