import { useCallback, useEffect, useRef, useState } from 'react'
import { describeError, type User } from '../lib/api'
import {
  callAndRing,
  dueReminder,
  elderApi,
  markReminderDone,
  reminderDone,
  type DueReminder,
  type Ring,
  type Schedule,
} from '../lib/elderApi'
import { easyT } from '../lib/easyI18n'
import { htmlLang } from '../lib/languages'
import { armRingtone } from '../lib/ringtone'
import { IncomingCall } from './IncomingCall'
import { PhoneIcon } from './Icons'

export const RING_POLL_MS = 5000
export const REMINDER_TICK_MS = 30_000
export const SCHEDULES_REFRESH_MS = 10 * 60_000

/** Shows a system notification for a reminder, only if the person allowed it in Settings. */
export function notifyReminder(title: string, body: string): boolean {
  if (typeof window === 'undefined' || typeof window.Notification !== 'function') return false
  if (window.Notification.permission !== 'granted') return false
  try {
    new window.Notification(title, { body, tag: 'saath-reminder' })
    return true
  } catch {
    return false
  }
}

/**
 * App-wide: polls for incoming rings while the app is open (and not in a call) and
 * shows the full-screen card; checks call plans every 30 s and shows a reminder card
 * from five minutes before a planned time to five after.
 */
export function CallAlerts({
  user,
  active,
  onJoin,
  onRinging,
  onIncomingChange,
}: {
  user: User
  /** False during a call: no polling, no cards. */
  active: boolean
  /** Accepting a ring, or "Call now" on a reminder: go to this room. */
  onJoin: (code: string) => void
  /** A ring we started, so the app can show "Ringing Nani…". */
  onRinging?: (ring: Ring, name: string) => void
  onIncomingChange?: (active: boolean) => void
}) {
  const [ring, setRing] = useState<Ring | null>(null)
  const [answering, setAnswering] = useState(false)
  const [note, setNote] = useState<string | null>(null)
  const [schedules, setSchedules] = useState<Schedule[]>([])
  const [due, setDue] = useState<DueReminder | null>(null)
  const [calling, setCalling] = useState(false)
  // Rings this tab already answered or turned down; a poll in flight must not bring them back.
  const handled = useRef<Set<number>>(new Set())
  const notified = useRef<Set<string>>(new Set())
  const lang = user.language

  useEffect(() => onIncomingChange?.(ring !== null), [ring, onIncomingChange])
  useEffect(() => () => onIncomingChange?.(false), [onIncomingChange])

  useEffect(() => armRingtone(), [])

  // ---- incoming rings: poll while the app is open ----
  useEffect(() => {
    if (!active) {
      setRing(null)
      return
    }
    let alive = true
    let timer: number | undefined
    const poll = async () => {
      window.clearTimeout(timer)
      try {
        const rings = await elderApi.incoming(user.id)
        if (!alive) return
        const next = rings.find((r) => !handled.current.has(r.id)) ?? null
        setRing((cur) => (cur && next && cur.id === next.id ? cur : next))
      } catch {
        /* offline or signed out: try again on the next tick */
      }
      if (alive && document.visibilityState !== 'hidden') timer = window.setTimeout(poll, RING_POLL_MS)
    }
    const onVisible = () => {
      if (document.visibilityState === 'visible') void poll()
    }
    void poll()
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      alive = false
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [user.id, active])

  const accept = async () => {
    if (!ring) return
    setAnswering(true)
    handled.current.add(ring.id)
    try {
      await elderApi.accept(ring.id)
      setRing(null)
      onJoin(ring.roomCode)
    } catch (err) {
      setRing(null)
      setNote(describeError(err))
    } finally {
      setAnswering(false)
    }
  }

  const decline = async () => {
    if (!ring) return
    handled.current.add(ring.id)
    const id = ring.id
    setRing(null)
    try {
      await elderApi.decline(id)
    } catch {
      /* it stopped ringing anyway */
    }
  }

  // ---- reminders: plans load now and every 10 minutes; checked every 30 s ----
  useEffect(() => {
    if (!active) return
    let alive = true
    const load = () =>
      elderApi.schedules(user.id).then(
        (s) => alive && setSchedules([...s.schedules, ...s.shared]),
        () => undefined,
      )
    void load()
    const t = window.setInterval(load, SCHEDULES_REFRESH_MS)
    return () => {
      alive = false
      window.clearInterval(t)
    }
  }, [user.id, active])

  useEffect(() => {
    if (!active || schedules.length === 0) {
      setDue(null)
      return
    }
    const check = () => {
      const found = dueReminder(schedules, Date.now())
      const show = found && !reminderDone(found.key) ? found : null
      setDue((cur) => (cur?.key === show?.key ? cur : show))
      if (show && !notified.current.has(show.key)) {
        notified.current.add(show.key)
        notifyReminder(easyT(lang, 'reminder', { name: show.schedule.displayName }), show.schedule.note ?? '')
      }
    }
    check()
    const t = window.setInterval(check, REMINDER_TICK_MS)
    return () => window.clearInterval(t)
  }, [schedules, active, lang])

  const later = useCallback(() => {
    if (due) markReminderDone(due.key)
    setDue(null)
  }, [due])

  const callNow = async () => {
    if (!due) return
    const person = due.schedule
    setCalling(true)
    try {
      const { code, ring: out } = await callAndRing(user.id, person.withUser.id)
      markReminderDone(due.key)
      setDue(null)
      if (out) onRinging?.(out, person.displayName)
      onJoin(code)
    } catch (err) {
      setNote(describeError(err))
    } finally {
      setCalling(false)
    }
  }

  if (!active) return null

  return (
    <>
      {ring && <IncomingCall ring={ring} lang={lang} busy={answering} onAccept={accept} onDecline={decline} />}
      {(due || note) && (
        <div className="call-alerts" aria-live="polite">
          {note && (
            <div className="reminder-card" role="status">
              <p>{note}</p>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setNote(null)}>
                OK
              </button>
            </div>
          )}
          {due && (
            <section className="reminder-card" aria-label={easyT(lang, 'reminder', { name: due.schedule.displayName })}>
              <p className="reminder-title" lang={htmlLang(lang)}>
                <PhoneIcon width={20} height={20} /> {easyT(lang, 'reminder', { name: due.schedule.displayName })}
              </p>
              {due.schedule.note && <p className="muted">{due.schedule.note}</p>}
              {due.schedule.starters.length > 0 && (
                <ul className="reminder-starters">
                  {due.schedule.starters.map((s) => (
                    <li key={s}>{s}</li>
                  ))}
                </ul>
              )}
              <div className="btn-row">
                <button type="button" className="btn btn-primary" onClick={callNow} disabled={calling} lang={htmlLang(lang)}>
                  <PhoneIcon /> {calling ? easyT(lang, 'calling', { name: due.schedule.displayName }) : easyT(lang, 'callNow')}
                </button>
                <button type="button" className="btn btn-ghost" onClick={later} disabled={calling} lang={htmlLang(lang)}>
                  {easyT(lang, 'decline')}
                </button>
              </div>
            </section>
          )}
        </div>
      )}
    </>
  )
}
