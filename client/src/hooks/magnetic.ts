import type { FrameLoop } from './frameLoop'
import { SPRINGS, isSettled, stepSpring, type Spring } from './spring'

/**
 * Buttons that lean toward the cursor when it comes within ~60 px and spring
 * back when it leaves. Opt in with `data-magnetic` (optionally a strength,
 * e.g. `data-magnetic="0.5"`), opt out with `data-magnetic="off"`. Primary
 * buttons and the hold-to-talk button are picked up by class, so screens need
 * no changes.
 *
 * The pull is written to the element's own `translate`, which composes with
 * the hover lift and press scale that CSS already does through `transform`.
 */
export const MAGNETIC_SELECTOR = '[data-magnetic], .btn-primary, .btn-lg, .talk-btn, .scroll-cue'

export interface Box {
  left: number
  top: number
  width: number
  height: number
}

export interface MagnetOptions {
  /** How far outside the box the pull reaches, in px. */
  radius?: number
  /** Share of the pointer's distance from the centre the button travels. */
  strength?: number
  /** Longest pull, in px. */
  max?: number
}

export const MAGNET_RADIUS = 60
export const MAGNET_MAX = 10

/**
 * The pull on a button for a pointer at (x, y). Full strength inside the box,
 * fading to nothing `radius` px outside it, never longer than `max` px.
 */
export function magneticOffset(x: number, y: number, box: Box, opts: MagnetOptions = {}): { x: number; y: number } {
  const radius = opts.radius ?? MAGNET_RADIUS
  const strength = opts.strength ?? 0.3
  const max = opts.max ?? MAGNET_MAX
  const right = box.left + box.width
  const bottom = box.top + box.height
  const dx = Math.max(box.left - x, 0, x - right)
  const dy = Math.max(box.top - y, 0, y - bottom)
  const gap = Math.hypot(dx, dy)
  if (gap >= radius || box.width <= 0 || box.height <= 0) return { x: 0, y: 0 }
  const falloff = 1 - gap / radius
  let ox = (x - (box.left + box.width / 2)) * strength * falloff
  let oy = (y - (box.top + box.height / 2)) * strength * falloff
  const len = Math.hypot(ox, oy)
  if (len > max) {
    ox = (ox / len) * max
    oy = (oy / len) * max
  }
  const r = (v: number) => Math.round(v * 100) / 100 || 0
  return { x: r(ox), y: r(oy) }
}

/** Strength from `data-magnetic`, or the default. Big buttons (the talk orb) pull less. */
export function strengthFor(el: HTMLElement, box: Box): number {
  const raw = Number.parseFloat(el.dataset.magnetic ?? '')
  if (Number.isFinite(raw) && raw > 0) return Math.min(raw, 1)
  // Full-width buttons barely move; the talk orb moves a little; ordinary buttons the most.
  if (box.width > 260) return 0.1
  return Math.min(box.width, box.height) > 90 ? 0.16 : 0.3
}

interface MagnetState {
  x: Spring
  y: Spring
  /** Rect at rest (the current pull taken out). */
  box: Box | null
}

/**
 * Binds the magnetic pull for the whole document. Pointer moves only record
 * the position; the shared frame loop measures (in a batch, only after a
 * scroll, resize or DOM change) and writes. Returns a cleanup function.
 */
export function installMagnetic(loop: FrameLoop, root: Document = document): () => void {
  const states = new Map<HTMLElement, MagnetState>()
  let els: HTMLElement[] = []
  let listDirty = true
  let rectsDirty = true
  let px: number | null = null
  let py = 0
  let pressed = false

  const usable = (el: HTMLElement) =>
    el.dataset.magnetic !== 'off' && !(el as HTMLButtonElement).disabled && el.getAttribute('aria-disabled') !== 'true'

  const measure = () => {
    if (listDirty) {
      els = [...root.querySelectorAll<HTMLElement>(MAGNETIC_SELECTOR)]
      for (const el of states.keys()) if (!el.isConnected) states.delete(el)
      listDirty = false
    }
    // All reads first, then the frame writes: no read-after-write thrash.
    for (const el of els) {
      const st = states.get(el) ?? { x: { x: 0, v: 0 }, y: { x: 0, v: 0 }, box: null }
      const r = el.getBoundingClientRect()
      st.box = r.width > 0 ? { left: r.left - st.x.x, top: r.top - st.y.x, width: r.width, height: r.height } : null
      states.set(el, st)
    }
    rectsDirty = false
  }

  const task = (dt: number) => {
    if (listDirty || rectsDirty) measure()
    let moving = false
    // Hold still while a button is pressed (hold-to-talk keeps its pointer capture).
    if (pressed) return false
    for (const [el, st] of states) {
      let tx = 0
      let ty = 0
      if (px !== null && st.box && usable(el)) {
        const o = magneticOffset(px, py, st.box, { strength: strengthFor(el, st.box) })
        tx = o.x
        ty = o.y
      }
      const atRest = tx === 0 && ty === 0 && st.x.x === 0 && st.y.x === 0
      if (atRest) continue
      st.x = stepSpring(st.x, tx, SPRINGS.magnet, dt)
      st.y = stepSpring(st.y, ty, SPRINGS.magnet, dt)
      if (tx === 0 && ty === 0 && isSettled(st.x, 0, 0.05) && isSettled(st.y, 0, 0.05)) {
        st.x = { x: 0, v: 0 }
        st.y = { x: 0, v: 0 }
        el.style.removeProperty('translate')
        delete el.dataset.mag
        continue
      }
      el.dataset.mag = 'on'
      el.style.translate = `${st.x.x.toFixed(2)}px ${st.y.x.toFixed(2)}px`
      moving = true
    }
    return moving
  }

  const wake = () => loop.add(task)

  const onMove = (e: PointerEvent) => {
    if (e.pointerType !== 'mouse') return
    px = e.clientX
    py = e.clientY
    wake()
  }
  const onDown = (e: PointerEvent) => {
    if (e.pointerType === 'mouse') pressed = true
  }
  const onUp = () => {
    pressed = false
    wake()
  }
  const onOut = (e: MouseEvent) => {
    if (e.relatedTarget) return
    px = null
    wake()
  }
  const onInvalidate = () => {
    rectsDirty = true
    if (px !== null) wake()
  }

  const mo = typeof MutationObserver === 'undefined' ? null : new MutationObserver(() => ((listDirty = true), (rectsDirty = true)))
  mo?.observe(root.body, { childList: true, subtree: true })

  const opts = { passive: true, capture: true } as const
  root.addEventListener('pointermove', onMove, opts)
  root.addEventListener('pointerdown', onDown, opts)
  root.addEventListener('pointerup', onUp, opts)
  root.addEventListener('pointercancel', onUp, opts)
  root.addEventListener('mouseout', onOut, opts)
  root.addEventListener('scroll', onInvalidate, opts)
  window.addEventListener('resize', onInvalidate, { passive: true })

  return () => {
    mo?.disconnect()
    loop.remove(task)
    root.removeEventListener('pointermove', onMove, opts)
    root.removeEventListener('pointerdown', onDown, opts)
    root.removeEventListener('pointerup', onUp, opts)
    root.removeEventListener('pointercancel', onUp, opts)
    root.removeEventListener('mouseout', onOut, opts)
    root.removeEventListener('scroll', onInvalidate, opts)
    window.removeEventListener('resize', onInvalidate)
    for (const el of states.keys()) {
      el.style.removeProperty('translate')
      delete el.dataset.mag
    }
    states.clear()
  }
}
