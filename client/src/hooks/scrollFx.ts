import type { FrameLoop } from './frameLoop'

/**
 * Page-level scroll extras:
 * - a thin Ember progress bar along the top on long pages (the welcome
 *   landing, the FAQ, or anything marked `data-progress`);
 * - a "Back to top" button once you are a full screen down (not in the call
 *   room, where the hold-to-talk dock owns the bottom corner).
 * Scroll events only record that something changed; the shared frame loop
 * reads scrollY once and writes one transform.
 */

export const LONG_PAGE_SELECTOR = '.welcome-page, .faq, [data-progress]'
const NO_TOP_SELECTOR = '.shell-call, .call-room, [data-back-to-top="off"]'

/** Share of the page scrolled, 0..1. */
export function scrollProgress(scrollY: number, scrollHeight: number, viewport: number): number {
  const max = scrollHeight - viewport
  if (max <= 0) return 0
  return Math.min(1, Math.max(0, scrollY / max))
}

/** Long enough to be worth a progress bar: at least half a screen to scroll. */
export function isLongPage(scrollHeight: number, viewport: number): boolean {
  return scrollHeight - viewport > viewport * 0.5
}

export function shouldShowTop(scrollY: number, viewport: number): boolean {
  return scrollY > viewport
}

const ARROW =
  '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M12 19V5M5 12l7-7 7 7"/></svg>'

export function installScrollFx(loop: FrameLoop, opts: { reduced: () => boolean }, root: Document = document): () => void {
  const bar = root.createElement('div')
  bar.className = 'fx-progress'
  bar.setAttribute('aria-hidden', 'true')
  const fill = root.createElement('span')
  bar.appendChild(fill)

  const top = root.createElement('button')
  top.type = 'button'
  top.className = 'fx-top'
  top.dataset.magnetic = '0.4'
  top.dataset.cursor = 'Top'
  top.dataset.show = 'off'
  top.setAttribute('aria-label', 'Back to top')
  top.innerHTML = ARROW

  root.body.append(bar, top)

  let scrollHeight = root.documentElement.scrollHeight
  let long = false
  let canTop = true
  let lastP = -1
  let lastTop: boolean | null = null
  let dirty = true

  const remeasure = () => {
    scrollHeight = root.documentElement.scrollHeight
    long = !!root.querySelector(LONG_PAGE_SELECTOR) && isLongPage(scrollHeight, window.innerHeight)
    canTop = !root.querySelector(NO_TOP_SELECTOR)
  }

  const task = () => {
    if (dirty) {
      remeasure()
      dirty = false
    }
    const vh = window.innerHeight
    const y = window.scrollY
    const p = long ? scrollProgress(y, scrollHeight, vh) : 0
    if (Math.abs(p - lastP) > 0.0005) {
      fill.style.transform = `scaleX(${p.toFixed(4)})`
      lastP = p
    }
    bar.dataset.show = long && p > 0.002 ? 'on' : 'off'
    const showTop = canTop && shouldShowTop(y, vh)
    if (showTop !== lastTop) {
      top.dataset.show = showTop ? 'on' : 'off'
      // Hidden means out of the tab order and away from screen readers too.
      top.tabIndex = showTop ? 0 : -1
      if (showTop) top.removeAttribute('aria-hidden')
      else top.setAttribute('aria-hidden', 'true')
      lastTop = showTop
    }
    return false
  }

  const wake = () => loop.add(task)
  const onScroll = () => wake()
  // Batched: many DOM changes in one frame cost one measure.
  const onResize = () => {
    dirty = true
    wake()
  }

  const toTop = () => {
    window.scrollTo({ top: 0, behavior: opts.reduced() ? 'auto' : 'smooth' })
    // Keyboard users land at the page heading, not on a button that is about to hide.
    const heading = root.querySelector<HTMLElement>('#root h1')
    if (heading) {
      if (!heading.hasAttribute('tabindex')) {
        heading.setAttribute('tabindex', '-1')
        heading.addEventListener('blur', () => heading.removeAttribute('tabindex'), { once: true })
      }
      heading.focus({ preventScroll: true })
    }
  }
  top.addEventListener('click', toTop)

  // Content height changes (a landing section, an FAQ answer) move the end of the page.
  const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(onResize)
  ro?.observe(root.body)
  const mo = typeof MutationObserver === 'undefined' ? null : new MutationObserver(onResize)
  const app = root.getElementById('root')
  if (app) mo?.observe(app, { childList: true, subtree: true })

  window.addEventListener('scroll', onScroll, { passive: true })
  window.addEventListener('resize', onResize, { passive: true })
  task()

  return () => {
    ro?.disconnect()
    mo?.disconnect()
    loop.remove(task)
    window.removeEventListener('scroll', onScroll)
    window.removeEventListener('resize', onResize)
    top.removeEventListener('click', toTop)
    bar.remove()
    top.remove()
  }
}
