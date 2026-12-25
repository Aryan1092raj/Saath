import { useEffect, useId, useRef, useState } from 'react'
import { initials } from './Avatar'
import { PhoneIcon, PhoneOffIcon } from './Icons'
import { easyT } from '../lib/easyI18n'
import { htmlLang, nativeName } from '../lib/languages'
import { startRingtone, vibrate } from '../lib/ringtone'
import type { Ring } from '../lib/elderApi'

/**
 * Full-screen "Nani is calling" card with a soft WebAudio ringtone. Accept joins the
 * room; Decline (or Escape) tells the caller. Words are in the viewer's language.
 */
export function IncomingCall({
  ring,
  lang,
  busy = false,
  onAccept,
  onDecline,
}: {
  ring: Ring
  /** The viewer's language, for the labels. */
  lang: string
  busy?: boolean
  onAccept: () => void
  onDecline: () => void
}) {
  const titleId = useId()
  const acceptRef = useRef<HTMLButtonElement>(null)
  const [left, setLeft] = useState(ring.secondsLeft)
  const caller = ring.caller
  const name = ring.displayName || caller?.name || ''

  useEffect(() => {
    const stop = startRingtone()
    vibrate()
    return stop
  }, [ring.id])

  useEffect(() => {
    setLeft(ring.secondsLeft)
    const t = window.setInterval(() => setLeft((n) => Math.max(0, n - 1)), 1000)
    return () => window.clearInterval(t)
  }, [ring.id, ring.secondsLeft])

  // Focus the big Accept button; keep focus inside the card; Escape declines.
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null
    acceptRef.current?.focus()
    return () => before?.focus?.()
  }, [ring.id])

  const onKey = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault()
      if (!busy) onDecline()
      return
    }
    if (e.key !== 'Tab') return
    const buttons = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'))
    if (buttons.length === 0) return
    const first = buttons[0]
    const last = buttons[buttons.length - 1]
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault()
      last.focus()
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault()
      first.focus()
    }
  }

  return (
    <div className="incoming" role="alertdialog" aria-modal="true" aria-labelledby={titleId} onKeyDown={onKey}>
      <div className="incoming-card">
        <div className="incoming-avatar" aria-hidden="true">
          <span className="incoming-pulse" />
          <span className="incoming-pulse two" />
          <span className="incoming-initials">{initials(name)}</span>
        </div>
        <h2 className="incoming-title" id={titleId} lang={htmlLang(lang)}>
          {easyT(lang, 'isCalling', { name })}
        </h2>
        {caller && (
          <p className="incoming-lang" lang={htmlLang(caller.language)}>
            {nativeName(caller.language)}
          </p>
        )}
        <p className="incoming-left mono" aria-live="off">
          {left > 0 ? `${left}s` : ''}
        </p>
        <div className="incoming-actions">
          <button
            ref={acceptRef}
            type="button"
            className="incoming-btn accept"
            onClick={onAccept}
            disabled={busy}
            lang={htmlLang(lang)}
          >
            <PhoneIcon width={34} height={34} />
            <span>{easyT(lang, 'answer')}</span>
          </button>
          <button type="button" className="incoming-btn decline" onClick={onDecline} disabled={busy} lang={htmlLang(lang)}>
            <PhoneOffIcon width={30} height={30} />
            <span>{easyT(lang, 'decline')}</span>
          </button>
        </div>
      </div>
    </div>
  )
}
