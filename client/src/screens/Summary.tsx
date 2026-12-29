import { useEffect, useState } from 'react'
import { api, describeError, type CallSummary, type Id } from '../lib/api'
import { htmlLang } from '../lib/languages'
import { questionsForOthers } from '../lib/questions'
import { ShareError, lastCall, shareApi, type Recap } from '../lib/shareApi'
import { familyApi, type FamilyMember } from '../lib/familyApi'
import { RelationChips } from '../components/Family'
import { Motes } from '../components/Motes'
import { MemoryCapsule } from '../components/MemoryCapsule'
import { EmptyArtOnly } from '../components/EmptyState'
import { ArrowIcon, NoteIcon, PhoneIcon, SpeakerIcon } from '../components/Icons'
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

const MEMORY_POLL_MS = 1500
const MEMORY_POLL_TRIES = 40

export function Summary({
  partnerName: nameInCall,
  onHome,
  onCallAgain,
  onPlanNext,
  code,
  userId,
  onOpenCare,
  onOpenLetters,
  onStart,
  pollMs = MEMORY_POLL_MS,
}: {
  partnerName: string | null
  onHome: () => void
  /** Opens a new call, ringing the person when the last one was with one person. May fail, e.g. offline. */
  onCallAgain: (to?: { id: Id; name: string }) => void | Promise<void>
  /** Plans a weekly call with the person this call was with. */
  onPlanNext?: (withId: Id) => void
  /** Room and user for the recap; falls back to the call this tab last opened. */
  code?: string
  userId?: Id
  /** The care list (every open care note). */
  onOpenCare?: () => void
  /** Voice letters, for what didn't fit in the call. */
  onOpenLetters?: () => void
  /** After a guest's demo call: sign up with their own name and voice. */
  onStart?: () => void
  pollMs?: number
}) {
  const [calling, setCalling] = useState(false)
  const [callError, setCallError] = useState<string | null>(null)
  const callAgain = async () => {
    setCalling(true)
    setCallError(null)
    try {
      await onCallAgain(partner ? { id: partner.user.id, name: partner.displayName } : undefined)
    } catch (err) {
      setCallError(describeError(err))
      setCalling(false)
    }
  }
  const remembered = lastCall()
  const recapCode = code ?? remembered?.code
  const recapUser = userId ?? remembered?.userId

  // Who the call was with, when it was one person: after a first call they can be given a name of your own.
  const [partner, setPartner] = useState<FamilyMember | null>(null)
  const [naming, setNaming] = useState(false)
  useEffect(() => {
    if (!recapCode || recapUser == null) return
    let alive = true
    familyApi.family(recapUser).then(
      (family) => {
        const here = family.filter((m) => m.lastRoomCode === recapCode)
        if (alive && here.length === 1) setPartner(here[0])
      },
      () => undefined,
    )
    return () => {
      alive = false
    }
  }, [recapCode, recapUser])
  const partnerName = partner?.nickname ?? nameInCall
  const callThem = async (nickname: string) => {
    if (!partner || recapUser == null) return
    setNaming(true)
    setCallError(null)
    try {
      await familyApi.setNickname(recapUser, partner.user.id, nickname)
      setPartner({ ...partner, nickname, displayName: nickname })
    } catch (err) {
      setCallError(describeError(err))
    } finally {
      setNaming(false)
    }
  }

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

      {partner && !partner.nickname && (
        <section className="card summary-name rise" aria-labelledby="name-title">
          <h2 className="h2" id="name-title">
            What do you call {partner.user.name}?
          </h2>
          <p className="faint">Only you see this. You can change it on the Family page.</p>
          <RelationChips value="" busy={naming} onPick={(r) => void callThem(r)} />
        </section>
      )}

      {summary ? (
        <section className="card memory-card rise" style={{ ['--d' as string]: '0.08s' }} aria-labelledby="memory-title">
          <MemoryCapsule />
          <div className="memory-emerge">
            <h2 className="h2" id="memory-title">
              What you talked about
            </h2>
            {summary.summary && <p className="summary-text">{summary.summary}</p>}
            {summary.mood && summary.mood !== 'unknown' && <p className="mood">It felt {summary.mood}</p>}
            {recapCode && recapUser != null && <RecapPlayer code={recapCode} userId={recapUser} />}
          </div>
        </section>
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

      {summary && (
        <div className="summary-grid">
          {questionsForOthers(summary.follow_ups).length > 0 && (
            <section className="card rise" style={{ ['--d' as string]: '0.12s' }} aria-labelledby="next-title">
              <h2 className="h2" id="next-title">
                Ask next time
              </h2>
              <p className="faint">Saved for your next call.</p>
              <ul className="followups">
                {questionsForOthers(summary.follow_ups).map((f, i) => (
                  <li key={i}>{f}</li>
                ))}
              </ul>
            </section>
          )}
          {recapCode && recapUser != null && <CareNotes code={recapCode} userId={recapUser} onOpenCare={onOpenCare} />}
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
        {partner && onPlanNext && (
          <button type="button" className="btn btn-ghost" onClick={() => onPlanNext(partner.user.id)}>
            Plan the next call
          </button>
        )}
        {onStart && (
          <button type="button" className="btn btn-ghost" onClick={onStart}>
            Use your own name and voice
          </button>
        )}
        {onOpenLetters && !onStart && (
          <button type="button" className="btn btn-ghost" onClick={onOpenLetters}>
            <NoteIcon /> Write {partnerName ? `${partnerName} ` : ''}a letter
          </button>
        )}
        <button className="btn btn-ghost" onClick={onHome}>
          Home <ArrowIcon />
        </button>
      </div>
    </div>
  )
}
