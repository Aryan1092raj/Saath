/**
 * When the decorative pointer effects may run. Cursor, magnetic pull and card
 * tilt need a real mouse or trackpad; every effect that moves on its own stops
 * with prefers-reduced-motion.
 */

const FINE = '(hover: hover) and (pointer: fine)'
const REDUCED = '(prefers-reduced-motion: reduce)'
const FORCED = '(forced-colors: active)'

function mq(query: string): MediaQueryList | null {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return null
  return window.matchMedia(query) ?? null
}

export function hasFinePointer(): boolean {
  return mq(FINE)?.matches === true
}

export function motionReduced(): boolean {
  return mq(REDUCED)?.matches === true
}

/** Easy mode (for grandparents) sets data-easy="1" on <html>: no decorative effects at all. */
export function easyModeOn(): boolean {
  return typeof document !== 'undefined' && document.documentElement?.getAttribute('data-easy') === '1'
}

/** Mouse-only effects: a hover-capable fine pointer and motion allowed. */
export function pointerFxAllowed(): boolean {
  return hasFinePointer() && !motionReduced() && !easyModeOn()
}

/**
 * The custom cursor replaces the system one, so it stays off in forced-colors
 * (high contrast) mode, where people often rely on their own cursor settings.
 */
export function cursorAllowed(): boolean {
  return pointerFxAllowed() && mq(FORCED)?.matches !== true
}

/** Effects that also suit touch (click bursts): only motion has to be allowed. */
export function motionFxAllowed(): boolean {
  return mq(REDUCED) !== null && !motionReduced() && !easyModeOn()
}

/** Calls `cb` when a media query changes (a mouse plugged in, motion turned off) or easy mode flips. */
export function onFxEnvChange(cb: () => void): () => void {
  const lists = [mq(FINE), mq(REDUCED), mq(FORCED)].filter((l): l is MediaQueryList => !!l && typeof l.addEventListener === 'function')
  lists.forEach((l) => l.addEventListener('change', cb))
  let observer: MutationObserver | null = null
  if (typeof MutationObserver === 'function' && typeof document !== 'undefined' && document.documentElement) {
    observer = new MutationObserver(cb)
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-easy'] })
  }
  return () => {
    lists.forEach((l) => l.removeEventListener('change', cb))
    observer?.disconnect()
  }
}
