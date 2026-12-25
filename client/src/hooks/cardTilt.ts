import type { FrameLoop } from './frameLoop'
import { SPRINGS, isSettled, stepSpring, type Spring } from './spring'
import { tiltFor } from './useTilt'

/**
 * Cards lean toward the cursor in 3D (at most ~6 degrees) with a soft
 * highlight that follows it, like light catching a tilted card. Opt in with
 * `data-tilt-card` (optionally a max angle, e.g. `data-tilt-card="3"`), opt out
 * with `data-tilt-card="off"`. Feature, step, family, FAQ and guide cards are
 * picked up by class.
 */
export const TILT_SELECTOR = '[data-tilt-card], .feature, .how-step, .sarvam-chip, .family-member, .faq-item, .guide-card'
export const TILT_MAX = 6

/** Rotation for a pointer position (-1..1 each way). Wide or tall cards tilt less around that axis. */
export function tiltAngles(px: number, py: number, width: number, height: number, max = TILT_MAX) {
  const r = (v: number) => Math.round(v * 100) / 100 || 0
  return {
    ry: r(px * max * Math.min(1, 380 / Math.max(width, 1))),
    rx: r(-py * max * Math.min(1, 260 / Math.max(height, 1))),
  }
}

/**
 * Tilt for a pointer at (x, y) over a card, so the far edge of a wide card
 * never swings out more than a few pixels.
 */
export function cardTilt(x: number, y: number, box: { left: number; top: number; width: number; height: number }, max = TILT_MAX) {
  const t = tiltFor(x, y, box, 1)
  return { px: t.px, py: t.py, ...tiltAngles(t.px, t.py, box.width, box.height, max) }
}

export function tiltMaxFor(el: HTMLElement): number {
  const raw = Number.parseFloat(el.dataset.tiltCard ?? '')
  return Number.isFinite(raw) && raw >= 0 ? Math.min(raw, 12) : TILT_MAX
}

interface Card {
  el: HTMLElement
  box: { left: number; top: number; width: number; height: number }
  max: number
  px: Spring
  py: Spring
  /** Highlight strength, 0..1. */
  o: Spring
  glare: HTMLElement | null
  hover: boolean
  /** We set position: relative ourselves and put it back at rest. */
  ownPos: boolean
}

/** The highlight: a clipped layer holding one soft spot that JS moves with transform. */
function glareFor(el: HTMLElement): HTMLElement {
  const g = document.createElement('span')
  g.className = 'fx-glare'
  g.setAttribute('aria-hidden', 'true')
  g.appendChild(document.createElement('i'))
  el.appendChild(g)
  return g
}

/**
 * Binds card tilt for the whole document. The card's rect is read once when
 * the pointer enters it (and again after a scroll), never while writing.
 */
export function installCardTilt(loop: FrameLoop, root: Document = document): () => void {
  const cards = new Map<HTMLElement, Card>()
  let px = 0
  let py = 0
  let pressed = false
  let current: HTMLElement | null = null

  const cardAt = (target: EventTarget | null): HTMLElement | null => {
    if (!(target instanceof Element)) return null
    const el = target.closest<HTMLElement>(TILT_SELECTOR)
    if (!el || el.dataset.tiltCard === 'off' || el.closest('.tilt')) return null
    return el
  }

  const enter = (el: HTMLElement) => {
    let c = cards.get(el)
    const r = el.getBoundingClientRect()
    if (!c) {
      const ownPos = getComputedStyle(el).position === 'static'
      if (ownPos) el.style.position = 'relative'
      c = {
        el,
        box: r,
        max: tiltMaxFor(el),
        px: { x: 0, v: 0 },
        py: { x: 0, v: 0 },
        o: { x: 0, v: 0 },
        glare: null,
        hover: true,
        ownPos,
      }
      cards.set(el, c)
    }
    c.box = { left: r.left, top: r.top, width: r.width, height: r.height }
    c.hover = true
    if (!c.glare?.isConnected) c.glare = glareFor(el)
    el.dataset.tiltFx = 'on'
  }

  const task = (dt: number) => {
    let moving = false
    for (const c of cards.values()) {
      const live = c.hover && !pressed && c.el.isConnected
      const t = live ? cardTilt(px, py, c.box, c.max) : { px: 0, py: 0 }
      c.px = stepSpring(c.px, t.px, SPRINGS.tilt, dt)
      c.py = stepSpring(c.py, t.py, SPRINGS.tilt, dt)
      c.o = stepSpring(c.o, live ? 1 : 0, SPRINGS.tilt, dt)
      if (!live && isSettled(c.px, 0, 0.004) && isSettled(c.py, 0, 0.004) && isSettled(c.o, 0, 0.01)) {
        c.el.style.removeProperty('transform')
        delete c.el.dataset.tiltFx
        if (c.ownPos) c.el.style.removeProperty('position')
        c.glare?.remove()
        cards.delete(c.el)
        continue
      }
      // Angles come from the sprung pointer position, so tilt and light move together.
      const s = { width: c.box.width, height: c.box.height }
      const { rx, ry } = tiltAngles(c.px.x, c.py.x, s.width, s.height, c.max)
      const lift = c.o.x * -2
      c.el.style.transform = `perspective(900px) rotateX(${rx.toFixed(2)}deg) rotateY(${ry.toFixed(2)}deg) translate3d(0, ${lift.toFixed(2)}px, 0)`
      // Written straight onto the highlight (not as inherited custom properties),
      // so only that layer restyles, and only transform and opacity change.
      if (c.glare) {
        c.glare.style.opacity = c.o.x.toFixed(3)
        const spot = c.glare.firstElementChild as HTMLElement | null
        if (spot) spot.style.transform = `translate3d(${(((c.px.x + 1) / 2) * s.width).toFixed(1)}px, ${(((c.py.x + 1) / 2) * s.height).toFixed(1)}px, 0)`
      }
      moving = true
    }
    return moving
  }

  const wake = () => loop.add(task)

  const onOver = (e: PointerEvent) => {
    if (e.pointerType !== 'mouse') return
    const el = cardAt(e.target)
    for (const c of cards.values()) c.hover = c.el === el
    // Measure once per entry into a card (also when coming back to one still settling).
    if (el && el !== current) enter(el)
    current = el
    px = e.clientX
    py = e.clientY
    wake()
  }
  const onMove = (e: PointerEvent) => {
    if (e.pointerType !== 'mouse' || cards.size === 0) return
    px = e.clientX
    py = e.clientY
    wake()
  }
  // Leaving the window (or into an iframe) fires no pointerover, so let go here.
  const onOut = (e: PointerEvent) => {
    if (e.relatedTarget) return
    current = null
    for (const c of cards.values()) c.hover = false
    wake()
  }
  const onDown = (e: PointerEvent) => {
    if (e.pointerType !== 'mouse') return
    // Drags inside a card (the guide's ribbon, a swipe) get a still card.
    pressed = true
    wake()
  }
  const onUp = () => {
    pressed = false
    wake()
  }
  const onScroll = () => {
    for (const c of cards.values()) if (c.hover) enter(c.el)
  }

  const opts = { passive: true, capture: true } as const
  root.addEventListener('pointerover', onOver, opts)
  root.addEventListener('pointermove', onMove, opts)
  root.addEventListener('pointerout', onOut, opts)
  root.addEventListener('pointerdown', onDown, opts)
  root.addEventListener('pointerup', onUp, opts)
  root.addEventListener('pointercancel', onUp, opts)
  root.addEventListener('scroll', onScroll, opts)

  return () => {
    loop.remove(task)
    root.removeEventListener('pointerover', onOver, opts)
    root.removeEventListener('pointermove', onMove, opts)
    root.removeEventListener('pointerout', onOut, opts)
    root.removeEventListener('pointerdown', onDown, opts)
    root.removeEventListener('pointerup', onUp, opts)
    root.removeEventListener('pointercancel', onUp, opts)
    root.removeEventListener('scroll', onScroll, opts)
    for (const c of cards.values()) {
      c.el.style.removeProperty('transform')
      if (c.ownPos) c.el.style.removeProperty('position')
      delete c.el.dataset.tiltFx
      c.glare?.remove()
    }
    cards.clear()
  }
}
