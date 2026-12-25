import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { prefersReducedMotion } from '../three/support'
import '../tour.css'

const STEPS = [
  {
    target: '.call-start',
    title: 'Start a call',
    body: 'Press the button to get a short code. Send it to your family, and they join from their own phone.',
  },
  {
    target: '.call-card .join',
    title: 'Got a code?',
    body: 'If someone sent you a code, type it here to join their call.',
  },
  {
    target: '.next-call',
    title: 'Plan the next call',
    body: 'Pick a day and time for a weekly call. Saath will remind you both.',
  },
  {
    target: '.home-hero',
    title: 'Your family and your voice',
    body: 'People you have called appear around you here. Below them, you can record your voice, so calls sound like you.',
  },
  {
    target: '.home-more',
    title: 'Between calls',
    body: 'Send a letter or a birthday wish, look back at your memories, or see small things to follow up from your calls.',
  },
  {
    target: '.assistant-open',
    title: 'Ask Saath',
    body: 'Press this button and say or type what you need. It can open a page, call someone or draft a letter. It checks with you before it calls or sends.',
  },
]

const PAD = 8
const GAP = 12
const clamp = (n: number, max: number) => Math.max(GAP, Math.min(n, max))

const isVisible = (target: string) => (document.querySelector(target)?.getClientRects().length ?? 0) > 0

/** Puts the spotlight on the target and the card beside it: below, above, left, right, or at the bottom edge. */
function place(r: DOMRect, radius: string, spot: HTMLElement, card: HTMLElement) {
  spot.style.transform = `translate(${r.left - PAD}px, ${r.top - PAD}px)`
  spot.style.width = `${r.width + PAD * 2}px`
  spot.style.height = `${r.height + PAD * 2}px`
  spot.style.borderRadius = parseFloat(radius) > 0 ? radius : ''

  const maxLeft = document.documentElement.clientWidth - card.offsetWidth - GAP
  const maxTop = window.innerHeight - card.offsetHeight - GAP
  const below = r.bottom + PAD + GAP
  const above = r.top - PAD - GAP - card.offsetHeight
  const before = r.left - PAD - GAP - card.offsetWidth
  const after = r.right + PAD + GAP
  let left = r.left + r.width / 2 - card.offsetWidth / 2
  let top = maxTop
  if (below <= maxTop) top = below
  else if (above >= GAP) top = above
  else if (before >= GAP || after <= maxLeft) {
    left = before >= GAP ? before : after
    top = r.top
  }
  card.style.transform = `translate(${clamp(left, maxLeft)}px, ${clamp(top, maxTop)}px)`
}

/** Points at the main controls on Home, one at a time. */
export function Tour({ onDone }: { onDone: () => void }) {
  const [steps, setSteps] = useState<typeof STEPS>([])
  const [at, setAt] = useState(0)
  const spot = useRef<HTMLDivElement>(null)
  const card = useRef<HTMLDivElement>(null)
  const step = steps[at]

  // Home can mount in the same commit as the tour, so its controls are looked up afterwards.
  useLayoutEffect(() => {
    const found = STEPS.filter((s) => isVisible(s.target))
    if (found.length === 0) onDone()
    else setSteps(found)
  }, [onDone])

  useEffect(() => {
    const before = document.activeElement as HTMLElement | null
    return () => {
      const back = before?.isConnected && before !== document.body ? before : document.getElementById('main')
      back?.focus({ preventScroll: true })
    }
  }, [])

  useEffect(() => {
    if (!step) return
    card.current?.focus({ preventScroll: true })
    let frame = 0
    let still = 0
    let lastTop = NaN
    let raf = 0
    // Every frame, because entrance animations and late data move the target as well as scroll and resize.
    const follow = () => {
      const el = document.querySelector(step.target)
      if (el && spot.current && card.current) {
        const r = el.getBoundingClientRect()
        place(r, getComputedStyle(el).borderRadius, spot.current, card.current)
        still = r.top === lastTop ? still + 1 : 0
        lastTop = r.top
        const middle = r.top + r.height / 2
        const lost = still === 10 && (middle < 0 || middle > window.innerHeight)
        // The app sets its own scroll position as Home opens, so the first scroll waits for that.
        if (++frame === 3 || lost) el.scrollIntoView({ block: 'start', behavior: prefersReducedMotion() ? 'auto' : 'smooth' })
      }
      raf = requestAnimationFrame(follow)
    }
    follow()
    return () => cancelAnimationFrame(raf)
  }, [step])

  if (!step) return null

  const last = at === steps.length - 1
  const next = () => setAt((n) => Math.min(n + 1, steps.length - 1))
  const back = () => setAt((n) => Math.max(n - 1, 0))

  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape') onDone()
    else if (e.key === 'ArrowRight') next()
    else if (e.key === 'ArrowLeft') back()
    else if (e.key === 'Tab') {
      const buttons = e.currentTarget.querySelectorAll('button')
      const first = buttons[0]
      const end = buttons[buttons.length - 1]
      const active = document.activeElement
      if (e.shiftKey ? active === first || active === e.currentTarget : active === end) {
        e.preventDefault()
        ;(e.shiftKey ? end : first).focus()
      }
    }
  }

  return (
    // Pressing the dimmed page does nothing, and focus stays in the card.
    <div className="tour" onMouseDown={(e) => e.preventDefault()}>
      <div className="tour-spot" ref={spot} />
      {/* A new card per step, so screen readers read each one when it takes focus. */}
      <div
        key={step.target}
        className="tour-card"
        ref={card}
        role="dialog"
        aria-modal="true"
        aria-labelledby="tour-title"
        aria-describedby="tour-body"
        tabIndex={-1}
        onKeyDown={onKey}
      >
        <p className="faint small">
          {at + 1} of {steps.length}
        </p>
        <h2 className="h2" id="tour-title">
          {step.title}
        </h2>
        <p id="tour-body">{step.body}</p>
        <div className="tour-actions">
          {!last && (
            <button type="button" className="btn-link tour-skip" onClick={onDone}>
              Skip
            </button>
          )}
          {at > 0 && (
            <button type="button" className="btn btn-ghost" onClick={back}>
              Back
            </button>
          )}
          <button type="button" className="btn btn-primary" onClick={last ? onDone : next}>
            {last ? 'Done' : 'Next'}
          </button>
        </div>
      </div>
    </div>
  )
}
