import { useEffect, useId, useRef, useState } from 'react'
import { describeError } from '../lib/api'
import { PhoneIcon } from './Icons'
import { Notice } from './Notice'
import '../nila.css'

/** The name the server gives her in a call (backend/app/companion.py). */
export const NILA = 'Nila (AI)'

/** Nila's picture: the moon she is named after. With `getLevel` its glow follows the voice that is playing. */
export function NilaFace({ getLevel }: { getLevel?: () => number }) {
  const svg = useRef<SVGSVGElement>(null)
  const id = useId().replace(/\W/g, '')
  useEffect(() => {
    if (!getLevel) return
    let frame = 0
    const draw = () => {
      svg.current?.style.setProperty('--level', Math.min(1, getLevel() * 2.2).toFixed(2))
      frame = requestAnimationFrame(draw)
    }
    frame = requestAnimationFrame(draw)
    return () => cancelAnimationFrame(frame)
  }, [getLevel])
  return (
    <svg ref={svg} className="nila-face" viewBox="0 0 120 120" aria-hidden="true">
      <defs>
        <radialGradient id={`${id}glow`}>
          <stop offset="0.5" stopColor="#ffe9c2" stopOpacity="0.75" />
          <stop offset="1" stopColor="#ffe9c2" stopOpacity="0" />
        </radialGradient>
        <radialGradient id={`${id}moon`} cx="0.36" cy="0.32" r="0.75">
          <stop offset="0" stopColor="#fffdf6" />
          <stop offset="0.55" stopColor="#f6e6c8" />
          <stop offset="1" stopColor="#d3b48c" />
        </radialGradient>
        <radialGradient id={`${id}night`} cx="0.34" cy="0.34" r="0.72">
          <stop offset="0.6" stopColor="#3b2559" stopOpacity="0" />
          <stop offset="1" stopColor="#3b2559" stopOpacity="0.62" />
        </radialGradient>
        <filter id={`${id}soft`} x="-20%" y="-20%" width="140%" height="140%">
          <feGaussianBlur stdDeviation="1.6" />
        </filter>
        <clipPath id={`${id}disc`}>
          <circle cx="60" cy="60" r="36" />
        </clipPath>
      </defs>
      <circle className="nila-halo" cx="60" cy="60" r="58" fill={`url(#${id}glow)`} />
      <circle cx="60" cy="60" r="36" fill={`url(#${id}moon)`} />
      <g clipPath={`url(#${id}disc)`}>
        <g filter={`url(#${id}soft)`} fill="#a98760" opacity="0.38">
          <path d="M38 44c5-9 17-11 22-5s-1 11-7 13-6 9-12 7-6-9-3-15Z" />
          <path d="M66 58c7-4 16-1 16 6s-7 8-11 13-11 3-11-4 1-12 6-15Z" />
          <ellipse cx="74" cy="42" rx="6" ry="4.5" />
          <ellipse cx="45" cy="76" rx="6.5" ry="4" />
          <circle cx="58" cy="87" r="3" />
        </g>
        <circle cx="60" cy="60" r="36" fill={`url(#${id}night)`} />
      </g>
    </svg>
  )
}

/** At the foot of each page: Nila, and one tap to call her. */
export function NilaBuddy({ onCall }: { onCall: () => Promise<void> }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const call = async () => {
    setBusy(true)
    setError(null)
    try {
      await onCall()
    } catch (err) {
      setError(describeError(err))
      setBusy(false)
    }
  }
  return (
    <aside className="nila-buddy" aria-label="Nila, our AI friend">
      <NilaFace />
      <div className="nila-words">
        <strong>No one free right now? Talk to me.</strong>
        <span className="muted">I'm Nila, an AI. I like a chat, and I can look things up on the web.</span>
        {error && <Notice onClose={() => setError(null)}>{error}</Notice>}
      </div>
      <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => void call()}>
        <PhoneIcon /> {busy ? 'Calling…' : 'Call Nila'}
      </button>
    </aside>
  )
}
