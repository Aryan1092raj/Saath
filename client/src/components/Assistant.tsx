import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { MicError, Recorder } from '../audio/recorder'
import { describeError, type User } from '../lib/api'
import { assistantApi, type AssistantAction, type AssistantPage, type Said } from '../lib/assistantApi'
import { lettersApi } from '../lib/careApi'
import { callAndRing, elderApi, formatDays, type Ring, type Weekday } from '../lib/elderApi'
import { familyApi, tzMinutes } from '../lib/familyApi'
import { htmlLang } from '../lib/languages'
import { CloseIcon, MicIcon, SparkIcon, StopIcon } from './Icons'
import { jugnuCue, useJugnu } from './Jugnu'
import '../assistant.css'

const MAX_RECORDING_MS = 28_000 // the server takes 30 s
const EXAMPLES = ['Show my past calls', 'Call Mum', 'Write a letter to Nani about my new job']

/** What waits for a tap before it happens. Opening a page needs none. */
type Pending = Exclude<AssistantAction, { type: 'open_page' | 'call_companion' }>

/** Say or type what you need: it opens pages, and prepares calls, letters, notes and plans to confirm. */
export function Assistant({
  user,
  onOpenPage,
  onEnterCall,
  onCallDost,
  onRinging,
}: {
  user: User
  onOpenPage: (page: AssistantPage) => void
  onCallDost: () => Promise<void>
  onEnterCall: (code: string) => void
  onRinging: (ring: Ring, name: string) => void
}) {
  const [enabled, setEnabled] = useState(false)
  const [open, setOpen] = useState(false)
  const [away, setAway] = useState(false)
  const [log, setLog] = useState<Said[]>([])
  const [text, setText] = useState('')
  const [pending, setPending] = useState<Pending | null>(null)
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const [recording, setRecording] = useState(false)
  const recorder = useMemo(() => new Recorder(), [])
  const limit = useRef<number | undefined>(undefined)
  const input = useRef<HTMLInputElement>(null)
  /** The last draft sent and its key, so trying again after a lost answer can't send it twice. */
  const tried = useRef<{ what: string; key: string } | null>(null)
  const opener = useRef<HTMLButtonElement>(null)
  const end = useRef<HTMLDivElement>(null)

  useEffect(() => {
    let alive = true
    assistantApi.enabled().then(
      (on) => alive && setEnabled(on),
      () => undefined,
    )
    return () => {
      alive = false
      window.clearTimeout(limit.current)
      recorder.close()
    }
  }, [recorder, user.id])

  useEffect(() => {
    if (open) input.current?.focus()
  }, [open])
  useEffect(() => {
    // Braces matter: newer Chrome returns a promise here, and React would call it as the cleanup.
    end.current?.scrollIntoView?.({ block: 'nearest' })
  }, [log, pending, busy])

  const say = (role: Said['role'], content: string) => setLog((l) => [...l, { role, content }])

  const ask = async (said: string | Blob) => {
    setBusy(true)
    if (typeof said === 'string') say('user', said)
    try {
      // An open draft goes along, so "make it shorter" works. It stays on screen until something replaces it.
      const open: Said[] =
        pending && 'text' in pending
          ? [{ role: 'assistant', content: `Unsent ${pending.type === 'send_note' ? 'note' : 'letter'} to ${pending.name}:\n${draft}` }]
          : []
      const answer = await assistantApi.ask(said, [...log, ...open])
      if (typeof said !== 'string') say('user', answer.heard)
      const action = answer.action
      if (!action) say('assistant', answer.reply)
      else if (action.type === 'call_companion') await onCallDost()
      else if (action.type === 'open_page') {
        say('assistant', 'Opening it now.')
        onOpenPage(action.page)
      } else {
        if ('text' in action) setDraft(action.text)
        setPending(action)
      }
    } catch (err) {
      say('assistant', describeError(err))
    } finally {
      setBusy(false)
    }
  }

  const submit = (e: FormEvent) => {
    e.preventDefault()
    const said = text.trim()
    if (!said || busy) return
    setText('')
    void ask(said)
  }

  const stopRecording = async () => {
    window.clearTimeout(limit.current)
    const take = await recorder.stop()
    recorder.close()
    setRecording(false)
    if (take && take.seconds >= 0.4) void ask(take.blob)
    else say('assistant', "I didn't hear anything. Tap the microphone and speak, then tap it again.")
  }

  const startRecording = async () => {
    setRecording(true)
    try {
      await recorder.start()
      if (recorder.isRecording) limit.current = window.setTimeout(() => void stopRecording(), MAX_RECORDING_MS)
      else setRecording(false) // closed while the browser was asking
    } catch (err) {
      setRecording(false)
      say('assistant', err instanceof MicError ? err.message : describeError(err))
    }
  }

  const close = () => {
    window.clearTimeout(limit.current)
    recorder.close()
    setRecording(false)
    setOpen(false)
    requestAnimationFrame(() => opener.current?.focus())
  }

  const confirm = async (action: Pending) => {
    setBusy(true)
    const text = draft.trim()
    const what = `${action.type} ${action.person_id} ${text}`
    if (tried.current?.what !== what) tried.current = { what, key: crypto.randomUUID() }
    const { key } = tried.current
    try {
      if (action.type === 'call_person') {
        const { code, ring } = await callAndRing(user.id, action.person_id)
        if (ring) onRinging(ring, action.name)
        onEnterCall(code)
        return
      }
      if (action.type === 'write_letter') await lettersApi.sendTyped(user.id, action.person_id, text, key)
      else if (action.type === 'send_note') await familyApi.sendTypedNote(user.id, action.person_id, text, key)
      else
        await elderApi.createSchedule(user.id, {
          withUserId: action.person_id,
          weekdays: action.weekdays as Weekday[],
          time: action.time,
          tzOffset: tzMinutes(),
          note: null,
        })
      tried.current = null
      setPending(null)
      if (action.type !== 'plan_call') jugnuCue('happy')
      say('assistant', action.type === 'plan_call' ? `Planned with ${action.name}.` : `Sent to ${action.name}.`)
    } catch (err) {
      say('assistant', describeError(err)) // the draft stays, so it can be sent again
    } finally {
      setBusy(false)
    }
  }

  useJugnu(open ? { perch: '.assistant-seat', mood: recording ? 'listening' : busy ? 'thinking' : 'idle' } : null)

  useEffect(() => {
    if (open) {
      setAway(false)
      return
    }
    const mq = window.matchMedia?.('(max-width: 767px)')
    let lastY = window.scrollY
    let timer: number | undefined
    const atEdge = () =>
      window.scrollY <= 16 || window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 24
    const onScroll = () => {
      if (mq && !mq.matches) {
        setAway(false)
        return
      }
      const y = window.scrollY
      if (y <= 16) setAway(false)
      else if (y > lastY + 4) setAway(true)
      else if (y < lastY - 4) setAway(false)
      lastY = y
      window.clearTimeout(timer)
      if (atEdge()) {
        timer = window.setTimeout(() => {
          if (atEdge()) setAway(false)
        }, 1000)
      }
    }
    const onChange = () => {
      if (mq && !mq.matches) setAway(false)
    }
    window.addEventListener('scroll', onScroll, { passive: true })
    mq?.addEventListener?.('change', onChange)
    return () => {
      window.removeEventListener('scroll', onScroll)
      mq?.removeEventListener?.('change', onChange)
      window.clearTimeout(timer)
    }
  }, [open])

  if (!enabled) return null
  if (!open)
    return (
      <button ref={opener} type="button" className={`assistant-open${away ? ' is-away' : ''}`} onClick={() => setOpen(true)}>
        <SparkIcon width={20} height={20} /> <span>Ask Saath</span>
      </button>
    )

  const lang = htmlLang(user.language)
  const drafting = pending !== null && 'text' in pending
  return (
    <section
      className="assistant card"
      role="dialog"
      aria-label="Ask Saath"
      onKeyDown={(e) => {
        if (e.key === 'Escape') close()
      }}
    >
      <header className="assistant-head">
        <span className="assistant-seat" data-jugnu-seat />
        <h2 className="card-title">Ask Saath</h2>
        <button type="button" className="icon-btn" onClick={close} aria-label="Close">
          <CloseIcon />
        </button>
      </header>

      <div className="assistant-log" aria-live="polite">
        {log.length === 0 && !busy && (
          <>
            <p className="muted">Say or type what you need. I can open pages, call family or Dost, write letters and notes or look things up on the web.</p>
            <div className="assistant-examples">
              {EXAMPLES.map((x) => (
                <button key={x} type="button" className="chip chip-btn" onClick={() => setText(x)}>
                  {x}
                </button>
              ))}
            </div>
          </>
        )}
        {log.map((m, i) => (
          <p key={i} className={`assistant-line${m.role === 'user' ? ' mine' : ''}`} lang={m.role === 'user' ? lang : undefined}>
            {m.content}
          </p>
        ))}
        {busy && !pending && <p className="assistant-line faint">Thinking…</p>}
        {pending && (
          <div className="assistant-confirm">
            <strong>
              {pending.type === 'call_person' && `Call ${pending.name} now?`}
              {pending.type === 'write_letter' && `Your letter to ${pending.name}`}
              {pending.type === 'send_note' && `Your note to ${pending.name}`}
              {pending.type === 'plan_call' &&
                `Call ${pending.name} every week: ${formatDays(pending.weekdays as Weekday[])} at ${pending.time}?`}
            </strong>
            {drafting && (
              <textarea
                className="input"
                rows={pending.type === 'write_letter' ? 8 : 3}
                maxLength={pending.type === 'write_letter' ? 4000 : 500}
                aria-label={`Text for ${pending.name}. You can change it.`}
                lang={lang}
                value={draft}
                readOnly={busy}
                onChange={(e) => setDraft(e.target.value)}
              />
            )}
            <div className="btn-row">
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={busy || (drafting && !draft.trim())}
                onClick={() => void confirm(pending)}
              >
                {busy ? 'One moment…' : pending.type === 'call_person' ? 'Call' : pending.type === 'plan_call' ? 'Plan it' : 'Send'}
              </button>
              <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => setPending(null)}>
                Cancel
              </button>
            </div>
          </div>
        )}
        <div ref={end} />
      </div>

      <form className="assistant-ask" onSubmit={submit}>
        <input
          ref={input}
          className="input"
          value={text}
          maxLength={1000}
          placeholder={recording ? 'Listening…' : 'What do you need?'}
          aria-label="What do you need?"
          onChange={(e) => setText(e.target.value)}
        />
        <button
          type="button"
          className={`icon-btn${recording ? ' on' : ''}`}
          disabled={busy}
          aria-pressed={recording}
          aria-label={recording ? 'Stop and ask' : 'Speak instead'}
          onClick={() => void (recording ? stopRecording() : startRecording())}
        >
          {recording ? <StopIcon /> : <MicIcon />}
        </button>
        <button type="submit" className="btn btn-primary btn-sm" disabled={busy || recording || !text.trim()}>
          Ask
        </button>
      </form>
    </section>
  )
}
