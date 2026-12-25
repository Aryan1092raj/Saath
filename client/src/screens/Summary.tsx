import { useEffect, useState } from 'react'
import { api, describeError, type CallSummary, type Id } from '../lib/api'
import { htmlLang } from '../lib/languages'
import { ShareError, lastCall, shareApi, type Recap } from '../lib/shareApi'
import { Mark } from '../components/Mark'
import { Motes } from '../components/Motes'
import { MemoryCapsule } from '../components/MemoryCapsule'
import { EmptyArtOnly } from '../components/EmptyState'
import { ArrowIcon, NoteIcon, PhoneIcon, ShieldIcon, SpeakerIcon } from '../components/Icons'
import { CareNotes } from '../components/CareNotes'
import { Notice } from '../components/Notice'
import '../share.css'

/** "Hear recap": the call memory translated into your language and read out by Bulbul. */
export function RecapPlayer({ code, userId }: { code: string; userId: Id }) {
  const [state, setState] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle')
  const [recap, setRecap] = useState<Recap | null>(null)
  const [error, setError] = useState<string | null>(null)

  const load = async () => {
    setState('loading')
    setError(null)
    try {
      setRecap(await shareApi.recap(code, userId))
      setState('ready')
    } catch (err) {
      setError(err instanceof ShareError ? err.message : 'The recap could not be made right now.')
      setState('error')
    }
  }

  return (
    <div className="recap">
      {state !== 'ready' && (
        <button type="button" className="btn btn-ghost recap-btn" onClick={load} disabled={state === 'loading'}>
          <SpeakerIcon width={16} height={16} /> {state === 'loading' ? 'Making your recap…' : 'Hear recap'}
        </button>
      )}
      {error && (
        <p className="recap-error" role="alert">
          {error}
        </p>
      )}
      {recap && state === 'ready' && (
        <>
          <audio className="recap-audio" controls autoPlay src={recap.audio_url}>
            <track kind="captions" />
          </audio>
          <p className="recap-text" lang={htmlLang(recap.language)}>
            {recap.text}
          </p>
        </>
      )}
    </div>
  )
}

function moodEmoji(mood: string): string {
  const m = mood.toLowerCase()
  if (/(happy|joy|cheer|excit|celebrat|fun|laugh)/.test(m)) return '☀️'
  if (/(warm|love|affection|tender|caring|sweet)/.test(m)) return '🧡'
  if (/(nostalg|reminisc|memor)/.test(m)) return '📻'
  if (/(worr|anxious|concern|stress)/.test(m)) return '🌧️'
  if (/(sad|miss|lonely|low)/.test(m)) return '🌙'
  if (/(calm|peace|relax|easy)/.test(m)) return '🍃'
  return '🪔'
}

const MEMORY_POLL_MS = 1500
const MEMORY_POLL_TRIES = 40

export function Summary({
  partnerName,
  onHome,
  onCallAgain,
  code,
  userId,
  onOpenCare,
  onOpenLetters,
  pollMs = MEMORY_POLL_MS,
}: {
  partnerName: string | null
  onHome: () => void
  /** Opens a new call (a fresh room and its invite link). May fail, e.g. offline. */
  onCallAgain: () => void | Promise<void>
  /** Room and user for the recap; falls back to the call this tab last opened. */
  code?: string
  userId?: Id
  /** The care list (every open care note). */
  onOpenCare?: () => void
  /** Voice letters, for what didn't fit in the call. */
  onOpenLetters?: () => void
  pollMs?: number
}) {
  const [calling, setCalling] = useState(false)
  const [callError, setCallError] = useState<string | null>(null)
  const callAgain = async () => {
    setCalling(true)
    setCallError(null)
    try {
      await onCallAgain()
    } catch (err) {
      setCallError(describeError(err))
      setCalling(false)
    }
  }
  const remembered = lastCall()
  const recapCode = code ?? remembered?.code
  const recapUser = userId ?? remembered?.userId

  // The call ends at once; Saath writes its memory just after, so ask until it is there.
  const [summary, setSummary] = useState<CallSummary | null>(null)
  const [writing, setWriting] = useState(!!recapCode)
  useEffect(() => {
    if (!recapCode) return
    let alive = true
    let timer: ReturnType<typeof setTimeout> | undefined
    let tries = 0
    const load = async () => {
      tries += 1
      const memory = await api.callMemory(recapCode).catch(() => null)
      if (!alive) return
      if (memory) setSummary(memory)
      else if (tries < MEMORY_POLL_TRIES) timer = setTimeout(load, pollMs)
      else setWriting(false)
    }
    void load()
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [recapCode, pollMs])
  return (
    <div className="summary">
      <header className="summary-head">
        {/* with a memory to show, the capsule below holds the page's canvas and this burst stays CSS */}
        <Motes burst flat={!!summary} />
        <Mark size={44} animate />
        <div>
          <p className="eyebrow rise">Call memory</p>
          <h1 className="display rise" style={{ ['--d' as string]: '0.04s' }}>
            {partnerName ? (
              <>
                You & <em className="them">{partnerName}</em>
              </>
            ) : (
              <>
                That was <em>lovely</em>.
              </>
            )}
          </h1>
        </div>
      </header>

      {summary ? (
        <div className="summary-grid">
          <div className="card memory-card rise" style={{ ['--d' as string]: '0.08s' }}>
            <div className="card-title">
              <span className="idx mono">01</span>
              <h2 className="h2">What you talked about</h2>
            </div>
            <MemoryCapsule />
            <div className="memory-emerge">
              {summary.mood && (
                <p className="mood">
                  <span aria-hidden="true">{moodEmoji(summary.mood)}</span> {summary.mood}
                </p>
              )}
              {summary.summary && <p className="summary-text">{summary.summary}</p>}
            </div>
            {recapCode && recapUser != null && <RecapPlayer code={recapCode} userId={recapUser} />}
          </div>

          {summary.follow_ups.length > 0 && (
            <div className="card rise" style={{ ['--d' as string]: '0.12s' }}>
              <div className="card-title">
                <span className="idx mono">02</span>
                <h2 className="h2">Ask next time</h2>
              </div>
              <p className="faint">Saved for your next call, so you never run out of things to say.</p>
              <ol className="followups">
                {summary.follow_ups.map((f, i) => (
                  <li key={i}>{f}</li>
                ))}
              </ol>
            </div>
          )}
        </div>
      ) : (
        <div className="card summary-empty rise" style={{ ['--d' as string]: '0.08s' }}>
          <EmptyArtOnly art="calls" />
          <p className="summary-text" role="status">
            {writing
              ? 'The call is over. Saath is writing down what you talked about…'
              : 'The call is over. Its memory and next-call ideas will show up on your home screen.'}
          </p>
        </div>
      )}

      {summary && recapCode && recapUser != null && <CareNotes code={recapCode} userId={recapUser} onOpenCare={onOpenCare} />}

      {(onOpenLetters || onOpenCare) && (
        <div className="summary-more rise" style={{ ['--d' as string]: '0.15s' }}>
          {onOpenLetters && (
            <button type="button" className="btn btn-ghost btn-sm" onClick={onOpenLetters}>
              <NoteIcon width={16} height={16} /> Write {partnerName ? `${partnerName} ` : ''}a longer letter
            </button>
          )}
          {onOpenCare && (
            <button type="button" className="btn btn-ghost btn-sm" onClick={onOpenCare}>
              <ShieldIcon width={16} height={16} /> Care notes
            </button>
          )}
        </div>
      )}

      {callError && (
        <Notice kind="error" onClose={() => setCallError(null)}>
          {callError}
        </Notice>
      )}
      <div className="actions-row rise" style={{ ['--d' as string]: '0.16s' }}>
        <button className="btn btn-primary" onClick={callAgain} disabled={calling} aria-busy={calling || undefined}>
          <PhoneIcon /> {calling ? 'Opening a call…' : partnerName ? `Call ${partnerName} again` : 'Start a new call'}
        </button>
        <button className="btn btn-ghost" onClick={onHome}>
          Home <ArrowIcon />
        </button>
      </div>
    </div>
  )
}
