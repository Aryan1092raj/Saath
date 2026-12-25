import type { FrameLoop } from '../hooks/frameLoop'
import { SPRINGS, follow, isSettled, stepSpring, type Spring } from '../hooks/spring'

/**
 * The Ember cursor: a small orange dot on the pointer, a ring that trails it
 * on a spring, and a short halftone trail that shows only while the mouse
 * moves. Over 3D scenes and cards the ring grows and names what a press does
 * ("Drag", "Play", "Open"), read from the nearest `data-cursor` attribute or,
 * for markup we do not own, from a few known classes.
 *
 * Plain DOM, no React: it never re-renders on pointer moves. Decorative only
 * (aria-hidden); focus rings, keyboard and screen readers are untouched.
 */

export type CursorMode = 'native' | 'label' | 'hover' | 'disabled' | 'default'

export interface CursorState {
  mode: CursorMode
  label: string
  /**
   * How a label shows: a solid disc over scenes and cards (nothing to read
   * underneath), a small tag beside the pointer over buttons and links, so it
   * never covers their text.
   */
  kind?: 'disc' | 'tag'
}

/** Places where the system cursor is better: typing, iframes, explicit opt-out. */
const NATIVE =
  'textarea, select, iframe, [contenteditable=""], [contenteditable="true"], [data-cursor="native"], ' +
  'input:not([type="button"]):not([type="submit"]):not([type="reset"]):not([type="checkbox"]):not([type="radio"]):not([type="range"]):not([type="color"]):not([type="file"])'

const INTERACTIVE = 'a[href], button, [role="button"], [role="tab"], [role="link"], label[for], summary, input, [tabindex]:not([tabindex="-1"])'

/** Labels for markup without a data-cursor attribute (screens owned elsewhere). */
export const DEFAULT_LABELS: [selector: string, label: string][] = [
  ['.talk-btn', 'Hold'],
  ['.bridge-hit', 'Play'],
  ['.bridge-stage, .ribbon-band, .constellation, .orb-stage, .ring-wrap.talk-orb', 'Drag'],
]

const MAX_DEPTH = 14

/**
 * What the cursor should show over `target`. The innermost decision wins:
 * a button inside a draggable scene shows the button state, not "Drag".
 */
export function cursorStateFor(target: Element | null): CursorState {
  let el: Element | null = target
  for (let depth = 0; el && depth < MAX_DEPTH; depth++, el = el.parentElement) {
    if (el.matches(NATIVE)) return { mode: 'native', label: '' }
    const attr = el.getAttribute('data-cursor')
    if (attr !== null && attr !== '' && attr !== 'none') {
      // An open disclosure says what the next press does.
      const open = el.getAttribute('aria-expanded') === 'true'
      return { mode: 'label', label: attr === 'Open' && open ? 'Close' : attr, kind: el.matches(INTERACTIVE) ? 'tag' : 'disc' }
    }
    if (attr === 'none') return { mode: 'default', label: '' }
    if ((el as HTMLButtonElement).disabled === true || el.getAttribute('aria-disabled') === 'true') return { mode: 'disabled', label: '' }
    for (const [sel, label] of DEFAULT_LABELS) if (el.matches(sel)) return { mode: 'label', label, kind: el.matches(INTERACTIVE) ? 'tag' : 'disc' }
    if (el.matches(INTERACTIVE)) return { mode: 'hover', label: '' }
  }
  return { mode: 'default', label: '' }
}

const TRAIL = 6

interface Dot {
  x: number
  y: number
  el: HTMLElement
}

export interface CursorHandle {
  destroy(): void
  /** For tests: the current state shown. */
  readonly state: CursorState
}

/** Builds the cursor, binds it to the document and returns a cleanup function. */
export function installCursor(loop: FrameLoop, root: Document = document): CursorHandle {
  const html = root.documentElement
  const host = root.createElement('div')
  host.className = 'fx-cursor'
  host.setAttribute('aria-hidden', 'true')
  host.dataset.hidden = 'true'

  const trailBox = root.createElement('div')
  trailBox.className = 'fx-trail'
  const dots: Dot[] = []
  for (let i = 0; i < TRAIL; i++) {
    const d = root.createElement('i')
    d.style.setProperty('--i', String(i))
    trailBox.appendChild(d)
    dots.push({ x: 0, y: 0, el: d })
  }

  const ring = root.createElement('div')
  ring.className = 'fx-ring'
  const shape = root.createElement('div')
  shape.className = 'fx-ring-shape'
  const label = root.createElement('span')
  label.className = 'fx-ring-label'
  // The label is not inside the scaled shape, so its text never renders tiny and blown up.
  ring.append(shape, label)

  const dot = root.createElement('div')
  dot.className = 'fx-dot'

  host.append(trailBox, ring, dot)
  root.body.appendChild(host)

  let px = -100
  let py = -100
  let rx: Spring = { x: px, v: 0 }
  let ry: Spring = { x: py, v: 0 }
  let speed = 0
  let lastX = px
  let lastY = py
  let seen = false
  let state: CursorState = { mode: 'default', label: '' }

  const setState = (next: CursorState) => {
    if (next.mode === state.mode && next.label === state.label && next.kind === state.kind) return
    state = next
    host.dataset.mode = next.mode
    if (next.kind) host.dataset.kind = next.kind
    else delete host.dataset.kind
    if (next.label) label.textContent = next.label
    html.classList.toggle('fx-native', next.mode === 'native')
  }

  const place = (el: HTMLElement, x: number, y: number) => {
    el.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0)`
  }

  const task = (dt: number) => {
    // The dot sits exactly on the pointer.
    place(dot, px, py)
    rx = stepSpring(rx, px, SPRINGS.ring, dt)
    ry = stepSpring(ry, py, SPRINGS.ring, dt)
    place(ring, rx.x, ry.x)

    // Speed in px per second, smoothed, drives how visible the trail is.
    const moved = Math.hypot(px - lastX, py - lastY)
    lastX = px
    lastY = py
    const inst = dt > 0 ? moved / dt : 0
    speed += (inst - speed) * follow(14, dt)
    const show = Math.min(1, speed / 1400)

    // Each trail dot chases the one ahead of it.
    let ax = px
    let ay = py
    let trailing = false
    for (let i = 0; i < dots.length; i++) {
      const d = dots[i]
      const k = follow(28 - i * 3, dt)
      d.x += (ax - d.x) * k
      d.y += (ay - d.y) * k
      ax = d.x
      ay = d.y
      const o = show * (1 - i / dots.length) * 0.55
      d.el.style.opacity = o.toFixed(3)
      place(d.el, d.x, d.y)
      if (o > 0.004 || Math.abs(d.x - px) > 0.5 || Math.abs(d.y - py) > 0.5) trailing = true
    }

    return trailing || !isSettled(rx, px, 0.1) || !isSettled(ry, py, 0.1)
  }

  const show = () => {
    if (host.dataset.hidden) delete host.dataset.hidden
  }
  const hide = () => {
    host.dataset.hidden = 'true'
  }

  const onMove = (e: PointerEvent) => {
    if (e.pointerType !== 'mouse') {
      // A finger or pen on a hybrid device: give the system cursor back.
      html.classList.remove('fx-cursor-on')
      hide()
      return
    }
    px = e.clientX
    py = e.clientY
    if (!seen) {
      // First sight: start everything on the pointer so nothing flies in from a corner.
      seen = true
      rx = { x: px, v: 0 }
      ry = { x: py, v: 0 }
      lastX = px
      lastY = py
      for (const d of dots) {
        d.x = px
        d.y = py
      }
    }
    html.classList.add('fx-cursor-on')
    show()
    loop.add(task)
  }
  const onOver = (e: PointerEvent) => {
    if (e.pointerType !== 'mouse') return
    const t = e.target instanceof Element ? e.target : null
    setState(cursorStateFor(t))
    if (t?.closest('.btn-primary:not(:disabled)')) host.dataset.onPrimary = 'true'
    else delete host.dataset.onPrimary
  }
  const onOut = (e: MouseEvent) => {
    if (!e.relatedTarget) hide()
  }
  const onDown = (e: PointerEvent) => {
    if (e.pointerType === 'mouse') host.dataset.pressed = 'true'
  }
  const onUp = () => {
    delete host.dataset.pressed
  }
  const onBlur = () => hide()
  // A press can change what is under the pointer (a FAQ answer opens): look again once React has committed.
  const onClick = (e: MouseEvent) => {
    if (e.detail === 0 || typeof root.elementFromPoint !== 'function') return
    setTimeout(() => setState(cursorStateFor(root.elementFromPoint(px, py))), 0)
  }

  const opts = { passive: true, capture: true } as const
  root.addEventListener('pointermove', onMove, opts)
  root.addEventListener('pointerover', onOver, opts)
  root.addEventListener('mouseout', onOut, opts)
  root.addEventListener('pointerdown', onDown, opts)
  root.addEventListener('pointerup', onUp, opts)
  root.addEventListener('pointercancel', onUp, opts)
  root.addEventListener('click', onClick, opts)
  window.addEventListener('blur', onBlur)

  return {
    get state() {
      return state
    },
    destroy() {
      loop.remove(task)
      root.removeEventListener('pointermove', onMove, opts)
      root.removeEventListener('pointerover', onOver, opts)
      root.removeEventListener('mouseout', onOut, opts)
      root.removeEventListener('pointerdown', onDown, opts)
      root.removeEventListener('pointerup', onUp, opts)
      root.removeEventListener('pointercancel', onUp, opts)
      root.removeEventListener('click', onClick, opts)
      window.removeEventListener('blur', onBlur)
      html.classList.remove('fx-cursor-on', 'fx-native')
      host.remove()
    },
  }
}
