import { flushSync } from 'react-dom'
import { prefersReducedMotion } from '../three/support'

type Doc = Document & { startViewTransition?: (update: () => void) => unknown }

/** View Transitions run where the browser has them and motion is welcome. */
export function canViewTransition(doc: Doc | undefined = typeof document === 'undefined' ? undefined : document): boolean {
  return !!doc && typeof doc.startViewTransition === 'function' && !prefersReducedMotion()
}

/**
 * Runs a screen change inside a View Transition (a short cross-fade and slide,
 * styled in motion.css), or straight away where that isn't available. The
 * update is flushed synchronously so the browser snapshots the new screen.
 */
export function withViewTransition(update: () => void): void {
  const doc = typeof document === 'undefined' ? undefined : (document as Doc)
  if (!doc || !canViewTransition(doc)) {
    update()
    return
  }
  try {
    doc.startViewTransition!(() => flushSync(update))
  } catch {
    update()
  }
}

/** Marks <html> so CSS can leave screen entrances to the View Transition. */
export function markViewTransitions(): void {
  if (canViewTransition()) document.documentElement.classList.add('vt-on')
}
