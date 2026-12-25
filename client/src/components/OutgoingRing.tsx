import { useEffect, useState } from 'react'
import { elderApi, type Ring, type RingStatus } from '../lib/elderApi'
import { easyT } from '../lib/easyI18n'
import { htmlLang } from '../lib/languages'

export const OUTGOING_POLL_MS = 3000
/** How long a final word ("No answer") stays before the banner goes. */
export const OUTGOING_LINGER_MS = 6000

/**
 * A small banner while our ring waits for an answer: "Ringing Nani…", then
 * "Nani can't talk right now" or "No answer". Sits over any screen, a call included,
 * so the caller hears back without anyone touching the call screen.
 */
export function OutgoingRing({
  ring,
  name,
  lang,
  onDone,
}: {
  ring: Ring
  name: string
  lang: string
  onDone: () => void
}) {
  const [status, setStatus] = useState<RingStatus>(ring.status)

  useEffect(() => {
    if (status !== 'ringing') {
      const t = window.setTimeout(onDone, status === 'accepted' ? 1500 : OUTGOING_LINGER_MS)
      return () => window.clearTimeout(t)
    }
    let alive = true
    const t = window.setInterval(async () => {
      try {
        const now = await elderApi.ringStatus(ring.id)
        if (alive && now && now.status !== 'ringing') setStatus(now.status)
      } catch {
        /* keep the last word */
      }
    }, OUTGOING_POLL_MS)
    return () => {
      alive = false
      window.clearInterval(t)
    }
  }, [ring.id, status, onDone])

  const stop = async () => {
    setStatus('cancelled')
    try {
      await elderApi.cancel(ring.id)
    } catch {
      /* it may have just been answered */
    }
  }

  const text =
    status === 'ringing'
      ? easyT(lang, 'calling', { name })
      : status === 'declined'
        ? easyT(lang, 'busy', { name })
        : status === 'missed'
          ? easyT(lang, 'noAnswer')
          : status === 'accepted'
            ? `${name} ✓`
            : ''

  if (!text) return null
  return (
    <div className={`outgoing-ring ${status}`} role="status" lang={htmlLang(lang)}>
      {status === 'ringing' && <span className="outgoing-dot" aria-hidden="true" />}
      <span>{text}</span>
      {status === 'ringing' ? (
        <button type="button" className="btn btn-ghost btn-sm" onClick={stop}>
          {easyT(lang, 'end')}
        </button>
      ) : (
        <button type="button" className="btn btn-ghost btn-sm" onClick={onDone} aria-label="Dismiss">
          ×
        </button>
      )}
    </div>
  )
}
