import { useEffect, useState, type RefObject } from 'react'

/**
 * Blocks that fade and slide up as they scroll into view. Anything can opt in
 * with a `data-reveal` attribute (and opt out with `data-reveal="off"`); the
 * common blocks below are picked up on their own, so screens need no changes.
 */
export const REVEAL_SELECTOR = [
  '[data-reveal]',
  '.rise',
  '.card',
  '.panel',
  '.hero-panel',
  '.chip',
  '.call-list > li',
  '.followups > li',
  '.page-head > *',
  '.family-grid > li',
  '.nudge-list > li',
  '.note-list > li',
  '.notes-tabs',
].join(', ')

const STAGGER_MS = 45
const MAX_STAGGER = 6

function supported(): boolean {
  return typeof window !== 'undefined' && 'IntersectionObserver' in window && 'MutationObserver' in window
}

function reducedMotion(): boolean {
  return typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)')?.matches === true
}

/**
 * Watches the page for reveal blocks and animates each one the first time it
 * enters the viewport. Blocks that enter together are staggered a little.
 *
 * Nothing is hidden unless IntersectionObserver exists and motion is allowed:
 * the `reveal-on` class on <html> is what turns the hidden state on, so jsdom,
 * old browsers and reduced-motion users always see everything.
 *
 * @returns a function that stops watching and shows any blocks still waiting.
 */
export function installReveal(root: HTMLElement = document.body): () => void {
  if (!supported() || reducedMotion()) return () => undefined
  const html = document.documentElement
  html.classList.add('reveal-on')

  const io = new IntersectionObserver(
    (entries) => {
      let n = 0
      for (const entry of entries) {
        if (!entry.isIntersecting) continue
        const el = entry.target as HTMLElement
        io.unobserve(el)
        // Blocks that set their own --d delay keep it; the rest get a batch stagger.
        if (!el.style.getPropertyValue('--d')) {
          el.style.setProperty('--rv-d', `${Math.min(n, MAX_STAGGER) * STAGGER_MS}ms`)
          n++
        }
        el.dataset.rv = 'in'
      }
    },
    { rootMargin: '0px 0px -6% 0px', threshold: 0.08 },
  )

  const watch = (el: Element) => {
    if (!(el instanceof HTMLElement) || el.dataset.rv || el.dataset.reveal === 'off') return
    el.dataset.rv = 'wait'
    io.observe(el)
  }

  const scan = (node: Node) => {
    if (!(node instanceof Element)) return
    if (node.matches(REVEAL_SELECTOR)) watch(node)
    node.querySelectorAll(REVEAL_SELECTOR).forEach(watch)
  }

  const forget = (node: Node) => {
    if (!(node instanceof Element)) return
    if (node.matches('[data-rv="wait"]')) io.unobserve(node)
    node.querySelectorAll('[data-rv="wait"]').forEach((el) => io.unobserve(el))
  }

  // Mutation callbacks run before the next paint, so new blocks never flash in and out.
  const mo = new MutationObserver((records) => {
    for (const r of records) {
      r.addedNodes.forEach(scan)
      r.removedNodes.forEach(forget)
    }
  })

  scan(root)
  mo.observe(root, { childList: true, subtree: true })

  return () => {
    mo.disconnect()
    io.disconnect()
    root.querySelectorAll<HTMLElement>('[data-rv="wait"]').forEach((el) => (el.dataset.rv = 'in'))
    html.classList.remove('reveal-on')
  }
}

/**
 * Per-component version: true once the element has been on screen. Starts
 * true where IntersectionObserver is missing or motion is reduced.
 */
export function useReveal(ref: RefObject<Element | null>, once = true): boolean {
  const [shown, setShown] = useState(() => !supported() || reducedMotion())

  useEffect(() => {
    const el = ref.current
    if (!el || !supported() || reducedMotion()) {
      setShown(true)
      return
    }
    const io = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting) {
          setShown(true)
          if (once) io.disconnect()
        } else if (!once) setShown(false)
      },
      { rootMargin: '0px 0px -6% 0px', threshold: 0.08 },
    )
    io.observe(el)
    return () => io.disconnect()
  }, [ref, once])

  return shown
}
