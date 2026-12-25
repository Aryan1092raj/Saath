/**
 * A tiny burst of halftone dots where a button is clicked or tapped (300 ms).
 * Keyboard presses (event.detail === 0) get none: they have no point to burst
 * from, and the focus ring already shows where they are. Opt out with
 * `data-burst="off"` on the button or any ancestor.
 */

export const BURST_SELECTOR = 'button, .btn, [role="button"], .chip-btn, .lang-btn'
export const BURST_DOTS = 8
const LIFE_MS = 340
const MAX_LIVE = 4

/** Angle (deg) and distance (px) for each dot: evenly spread, with a little jitter. */
export function burstDots(n = BURST_DOTS, seed = 0): { a: number; d: number; s: number }[] {
  return Array.from({ length: n }, (_, i) => {
    const j = Math.sin((i + 1) * 12.9898 + seed * 78.233) * 43758.5453
    const r = j - Math.floor(j)
    return { a: Math.round((360 / n) * i + (r - 0.5) * 18), d: Math.round(14 + r * 10), s: Math.round((0.7 + r * 0.6) * 100) / 100 }
  })
}

export function burstTarget(target: EventTarget | null): HTMLElement | null {
  if (!(target instanceof Element)) return null
  const el = target.closest<HTMLElement>(BURST_SELECTOR)
  if (!el || el.closest('[data-burst="off"]')) return null
  if ((el as HTMLButtonElement).disabled || el.getAttribute('aria-disabled') === 'true') return null
  return el
}

export function installClickBurst(root: Document = document): () => void {
  let live = 0
  let seed = 0

  const spawn = (x: number, y: number) => {
    if (live >= MAX_LIVE) return
    live++
    const b = root.createElement('div')
    b.className = 'fx-burst'
    b.setAttribute('aria-hidden', 'true')
    b.style.transform = `translate3d(${Math.round(x)}px, ${Math.round(y)}px, 0)`
    for (const d of burstDots(BURST_DOTS, seed++)) {
      const i = root.createElement('i')
      i.style.setProperty('--a', `${d.a}deg`)
      i.style.setProperty('--dist', `${d.d}px`)
      i.style.setProperty('--s', String(d.s))
      b.appendChild(i)
    }
    root.body.appendChild(b)
    setTimeout(() => {
      b.remove()
      live--
    }, LIFE_MS)
  }

  const onClick = (e: MouseEvent) => {
    if (e.detail === 0 || !burstTarget(e.target)) return
    spawn(e.clientX, e.clientY)
  }

  root.addEventListener('click', onClick, { passive: true, capture: true })
  return () => root.removeEventListener('click', onClick, { capture: true })
}
