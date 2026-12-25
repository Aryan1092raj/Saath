import { useCallback, useEffect, useState } from 'react'
import { describeError, type Id } from '../lib/api'
import { careApi, percent, type CareNote, type RoomCare } from '../lib/careApi'
import { htmlLang } from '../lib/languages'
import { CheckIcon, ShieldIcon } from './Icons'
import '../care.css'

/** How often and how long the summary waits for the care check, which runs after the call ends. */
export const CARE_POLL_MS = 1500
export const CARE_POLL_TRIES = 12

const KIND_ICON: Record<string, string> = { health: '🩺', low_mood: '🫶', follow_up: '📌', safety: '⚠️' }

/** One care note: what came up, the line it came from, how sure the model was, and what to do. */
export function CareNoteCard({
  note,
  onToggle,
  busy = false,
  showWith = false,
}: {
  note: CareNote
  onToggle?: (done: boolean) => void
  busy?: boolean
  showWith?: boolean
}) {
  return (
    <li className={`care-note kind-${note.kind}${note.done ? ' done' : ''}`}>
      <div className="care-note-head">
        <span className="care-kind" aria-hidden="true">
          {KIND_ICON[note.kind] ?? '•'}
        </span>
        <div className="care-note-title">
          <span className="care-label mono">
            {note.label}
            {showWith && note.withUser && <> · call with {note.withUser.name}</>}
          </span>
          <strong>{note.headline}</strong>
        </div>
        <span className="care-prob mono" title="How sure the model was">
          {percent(note.probability)}
        </span>
      </div>
      <span className="care-meter" aria-hidden="true">
        <i style={{ ['--p' as string]: note.probability }} />
      </span>
      {note.evidence && (
        <blockquote className="care-quote" lang={htmlLang(note.evidence.language)}>
          “{note.evidence.text}”
        </blockquote>
      )}
      {note.suggestion && <p className="care-suggestion">{note.suggestion}</p>}
      {onToggle && (
        <button
          type="button"
          className={`btn btn-sm ${note.done ? 'btn-ghost' : 'btn-ink'}`}
          onClick={() => onToggle(!note.done)}
          disabled={busy}
          aria-pressed={note.done}
        >
          <CheckIcon /> {note.done ? 'Done · undo' : 'Mark done'}
        </button>
      )}
    </li>
  )
}

/**
 * Care notes on the call summary. The check runs after the call ends, so this
 * asks again every 1.5 s for a little while until it is ready. Hidden when the
 * call had no check (nothing was said, or an older call).
 */
export function CareNotes({
  code,
  userId,
  onOpenCare,
  pollMs = CARE_POLL_MS,
}: {
  code: string
  userId: Id
  onOpenCare?: () => void
  pollMs?: number
}) {
  const [care, setCare] = useState<RoomCare | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<number | 'retry' | null>(null)
  // The check was still running after every poll: say so instead of spinning forever.
  const [gaveUp, setGaveUp] = useState(false)
  const [loadTry, setLoadTry] = useState(0)

  useEffect(() => {
    let alive = true
    let timer: ReturnType<typeof setTimeout> | null = null
    let tries = 0
    setGaveUp(false)
    const load = async () => {
      tries += 1
      try {
        const c = await careApi.room(code, userId)
        if (!alive) return
        setError(null)
        setCare(c)
        if (c.status === 'pending') {
          if (tries < CARE_POLL_TRIES) timer = setTimeout(load, pollMs)
          else setGaveUp(true)
        }
      } catch (err) {
        if (alive) setError(describeError(err))
      }
    }
    void load()
    return () => {
      alive = false
      if (timer) clearTimeout(timer)
    }
  }, [code, userId, pollMs, loadTry])

  const toggle = useCallback(
    async (note: CareNote, done: boolean) => {
      setBusy(note.id)
      setError(null)
      try {
        const updated = await careApi.setDone(note.id, userId, done)
        if (updated) setCare((c) => c && { ...c, notes: c.notes.map((n) => (n.id === note.id ? { ...n, done: updated.done } : n)) })
      } catch (err) {
        setError(describeError(err))
      } finally {
        setBusy(null)
      }
    },
    [userId],
  )

  const retry = async () => {
    setBusy('retry')
    setError(null)
    try {
      setCare(await careApi.retry(code, userId))
    } catch (err) {
      setError(describeError(err))
    } finally {
      setBusy(null)
    }
  }

  if (!care && !error) return null
  if (care && (care.status === 'skipped' || care.status === 'none') && !error) return null

  return (
    <section className="card care-card rise" style={{ ['--d' as string]: '0.14s' }} aria-live="polite">
      <div className="card-title">
        <span className="idx mono">03</span>
        <h2 className="h2">
          <ShieldIcon width={18} height={18} /> Care notes
        </h2>
      </div>
      {error && (
        <div className="care-failed">
          <p className="care-error" role="alert">
            {error}
          </p>
          {!care && (
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setLoadTry((n) => n + 1)}>
              Try again
            </button>
          )}
        </div>
      )}
      {care?.status === 'pending' && !gaveUp && (
        <p className="care-pending faint">
          <span className="care-spinner" aria-hidden="true" /> Looking back over the call for anything to follow up…
        </p>
      )}
      {care?.status === 'pending' && gaveUp && (
        <div className="care-failed">
          <p className="faint">This is taking longer than usual. Anything to follow up will show on the Care page.</p>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => setLoadTry((n) => n + 1)}>
            Check again
          </button>
        </div>
      )}
      {care?.status === 'failed' && (
        <div className="care-failed">
          <p className="faint">The care check couldn't run this time.</p>
          <button type="button" className="btn btn-ghost btn-sm" onClick={retry} disabled={busy === 'retry'}>
            {busy === 'retry' ? 'Checking…' : 'Try again'}
          </button>
        </div>
      )}
      {care?.status === 'ready' && care.notes.length === 0 && (
        <p className="faint">Nothing to follow up from this call. Sounds like everyone is doing well.</p>
      )}
      {care && care.notes.length > 0 && (
        <ul className="care-list">
          {care.notes.map((n) => (
            <CareNoteCard key={n.id} note={n} busy={busy === n.id} onToggle={(d) => void toggle(n, d)} />
          ))}
        </ul>
      )}
      {onOpenCare && care?.status === 'ready' && (
        <button type="button" className="btn-link" onClick={onOpenCare}>
          All care notes →
        </button>
      )}
    </section>
  )
}
