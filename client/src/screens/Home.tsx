import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { api, cleanRoomCode, describeError, type User } from '../lib/api'
import { familyApi, type FamilyMember, type NoteTarget, type Streak } from '../lib/familyApi'
import { NotesEntry, NudgeList, StreakBadge, StreakSlot } from '../components/Family'
import { careApi, lettersApi, type UserCare } from '../lib/careApi'
import { familyTimeApi } from '../lib/familyTimeApi'
import { CareChip, carePeople } from '../components/CareDot'
import { LANGUAGES, htmlLang, nativeName, type LangCode } from '../lib/languages'
import { FamilyConstellation } from '../components/FamilyConstellation'
import { prefersReducedMotion, useReducedMotion } from '../three/support'
import { Notice } from '../components/Notice'
import { ArrowIcon, CheckIcon, CopyIcon, MemoryIcon, NoteIcon, PhoneIcon, ShareIcon, ShieldIcon, SparkIcon } from '../components/Icons'
import { NextCall } from '../components/NextCall'
import { WeekPlanCard } from '../components/WeekPlanCard'
import { Bone, SkeletonGroup } from '../components/Skeleton'
import { ContactRequests } from '../components/ContactRequests'
import type { Ring } from '../lib/elderApi'
import '../family.css'

const GREETING: Record<LangCode, string> = {
  'hi-IN': 'नमस्ते',
  'ta-IN': 'வணக்கம்',
  'te-IN': 'నమస్కారం',
  'bn-IN': 'নমস্কার',
  'kn-IN': 'ನಮಸ್ಕಾರ',
  'ml-IN': 'നമസ്കാരം',
  'mr-IN': 'नमस्कार',
  'gu-IN': 'નમસ્તે',
  'pa-IN': 'ਸਤ ਸ੍ਰੀ ਅਕਾਲ',
  'od-IN': 'ନମସ୍କାର',
  'en-IN': 'Hello',
}

/** Cycles through the other languages' native names, one every few seconds. */
function OtherLanguages({ mine }: { mine: LangCode }) {
  const others = LANGUAGES.filter((l) => l.code !== mine)
  const reduced = useReducedMotion()
  const [i, setI] = useState(0)
  useEffect(() => {
    if (reduced) return
    const t = window.setInterval(() => setI((n) => (n + 1) % others.length), 2600)
    return () => window.clearInterval(t)
  }, [reduced, others.length])
  const l = others[i % others.length]
  return (
    <span className="cycle" key={l.code} lang={htmlLang(l.code)}>
      {l.native}
    </span>
  )
}

export function shareLink(code: string): string {
  const url = new URL(window.location.href)
  url.search = ''
  url.hash = ''
  url.searchParams.set('room', code)
  return url.toString()
}

const BETWEEN_CALLS = [
  { screen: 'letters', name: 'Letters', about: 'Talk it out, send it in their language', Icon: NoteIcon },
  { screen: 'wishes', name: 'Wishes', about: 'For birthdays and festivals, in their language', Icon: SparkIcon },
  { screen: 'memory-book', name: 'Memory book', about: 'Your calls and notes, month by month', Icon: MemoryIcon },
  { screen: 'care', name: 'Care', about: 'Small things from calls worth a follow-up', Icon: ShieldIcon },
] as const

export function Home({
  user,
  onEnterCall,
  onRedoVoice,
  onSignOut,
  onOpenNotes,
  onOpenChats,
  onRecordNote,
  onOpenCare,
  onOpenFamily,
  onOpenSchedules,
  onRinging,
  onOpen,
  onAddFamily,
}: {
  user: User
  onEnterCall: (code: string) => void
  onRedoVoice: () => void
  onSignOut: () => void
  /** Opens the voice-note inbox. Hidden when not given. */
  onOpenNotes?: () => void
  onOpenChats?: () => void
  /** Starts recording a voice note to someone. */
  onRecordNote?: (to: NoteTarget) => void
  /** Opens the Care screen (open care notes from past calls). */
  onOpenCare?: () => void
  /** Opens the Family page, at one person when given. */
  onOpenFamily?: (id?: string) => void
  /** Opens planned calls. The next-call line shows either way. */
  onOpenSchedules?: () => void
  /** A ring this screen started (a missed planned call), for the "Ringing…" banner. */
  onRinging?: (ring: Ring, name: string) => void
  /** Opens one of the things to do between calls. The block is hidden when not given. */
  onOpen?: (screen: (typeof BETWEEN_CALLS)[number]['screen'] | 'family-time') => void
  onAddFamily?: () => void
}) {
  const [creating, setCreating] = useState(false)
  const [created, setCreated] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const [joinCode, setJoinCode] = useState('')
  const [error, setError] = useState<string | null>(null)
  const copiedTimer = useRef<number | undefined>(undefined)
  // Family features load on their own; any failure just hides that part of Home.
  const [family, setFamily] = useState<FamilyMember[] | null>(null)
  const [familyFailed, setFamilyFailed] = useState(false)
  const [streak, setStreak] = useState<Streak | null>(null)
  const [unread, setUnread] = useState(0)
  const [newLetters, setNewLetters] = useState(0)
  /** Polls that wait for this person's free times. */
  const [polls, setPolls] = useState(0)
  const [care, setCare] = useState<UserCare | null>(null)
  const careByPerson = useMemo(() => carePeople(care), [care])
  const careCount = care?.openCount ?? 0
  const [createdFor, setCreatedFor] = useState<string | null>(null)
  const [callingId, setCallingId] = useState<string | null>(null)
  // Which family member is lit up in the constellation (visual only).
  const [litId, setLitId] = useState<string | null>(null)
  const callCardRef = useRef<HTMLDivElement>(null)
  // The person you haven't called for the longest.
  const callFirst = family?.length ? [...family].sort((a, b) => (b.daysSince ?? 0) - (a.daysSince ?? 0))[0] : null
  const shown = family?.find((m) => String(m.user.id) === litId) ?? callFirst

  useEffect(() => () => window.clearTimeout(copiedTimer.current), [])

  useEffect(() => {
    let alive = true
    familyApi.family(user.id).then(
      (f) => alive && setFamily(f),
      () => alive && setFamilyFailed(true),
    )
    familyApi.streak(user.id).then(
      (s) => alive && setStreak(s),
      () => undefined,
    )
    familyApi.notes(user.id).then(
      (b) => alive && setUnread(b.unread),
      () => undefined,
    )
    lettersApi.list(user.id).then(
      (b) => alive && setNewLetters(b.unread),
      () => undefined,
    )
    familyTimeApi
      .list()
      .then((list) => {
        if (alive) setPolls(list.filter((p) => !p.chosen_slot && p.members.some((m) => m.id === Number(user.id) && !m.answered)).length)
      })
      .catch(() => undefined)
    // Care notes are gentle reminders; if they can't load, Home just shows none.
    careApi.forUser(user.id).then(
      (c) => alive && setCare(c),
      () => alive && setCare(null),
    )
    return () => {
      alive = false
    }
  }, [user.id])

  const start = async () => {
    setCreating(true)
    setError(null)
    setCreatedFor(null)
    try {
      const { code } = await api.createRoom(user.id)
      setCreated(code)
    } catch (err) {
      setError(describeError(err))
    } finally {
      setCreating(false)
    }
  }

  /** One tap: open a room for this person and show the code to send them. */
  const callAgain = async (who: { user: User; displayName: string }) => {
    const key = String(who.user.id)
    setCallingId(key)
    setError(null)
    try {
      const { code } = await api.createRoom(user.id)
      setCreated(code)
      setCreatedFor(who.displayName)
      callCardRef.current?.scrollIntoView?.({ behavior: prefersReducedMotion() ? 'auto' : 'smooth', block: 'center' })
    } catch (err) {
      setError(describeError(err))
    } finally {
      setCallingId(null)
    }
  }

  const copy = async () => {
    if (!created) return
    try {
      await navigator.clipboard.writeText(shareLink(created))
      setCopied(true)
      window.clearTimeout(copiedTimer.current)
      copiedTimer.current = window.setTimeout(() => setCopied(false), 2000)
    } catch {
      setError('Could not copy. Long-press the code to copy it instead.')
    }
  }

  const share = async () => {
    if (!created) return
    const text = `${createdFor ? `${createdFor}, join` : 'Join'} me on Saath. We can talk in our own languages. Code: ${created}`
    if (navigator.share) {
      try {
        await navigator.share({ title: 'Saath call', text, url: shareLink(created) })
      } catch {
        /* user closed the share sheet */
      }
    } else {
      void copy()
    }
  }

  const join = (e: FormEvent) => {
    e.preventDefault()
    const code = cleanRoomCode(joinCode)
    if (code.length === 6) onEnterCall(code)
  }

  return (
    <div className="home">
      <section className="home-main">
        <header className="page-head home-head">
          <p className="greet rise" lang={htmlLang(user.language)}>
            {GREETING[user.language] ?? GREETING['en-IN']},
          </p>
          <h1 className="display rise" style={{ ['--d' as string]: '0.04s' }}>
            {user.name}.{' '}
            <em className="shimmer" data-text="Call home?">
              Call home?
            </em>
          </h1>
          <div className="family-strip rise" style={{ ['--d' as string]: '0.06s' }}>
            {streak ? <StreakBadge streak={streak} /> : <StreakSlot />}
            {onOpenNotes && <NotesEntry unread={unread} onOpen={onOpenNotes} />}
            {onOpenChats && (
              <button type="button" className="notes-entry chats-entry" onClick={onOpenChats}>
                <NoteIcon width={18} height={18} />
                <span>Family chat</span>
              </button>
            )}
            <CareChip count={careCount} onOpen={onOpenCare} />
            {polls > 0 && onOpen && (
              <button type="button" className="care-chip" onClick={() => onOpen('family-time')}>
                <span className="care-dot-pip" aria-hidden="true" />
                <span>{polls === 1 ? '1 poll needs your times' : `${polls} polls need your times`}</span>
              </button>
            )}
          </div>
        </header>

        {error && <Notice onClose={() => setError(null)}>{error}</Notice>}

        <ContactRequests />

        <div className="card call-card rise" style={{ ['--d' as string]: '0.08s' }} ref={callCardRef}>
          <div className="call-card-inner">
            {!created ? (
              <div className="call-start">
                <div className="card-title">
                  <h2 className="h2">Start a call</h2>
                </div>
                <p className="muted">You'll get a short code. Send it to Nani, Papa, anyone. They join from their phone.</p>
                {family === null && !familyFailed && (
                  <SkeletonGroup label="Loading your family…" className="home-family-loading">
                    <Bone h="48px" />
                  </SkeletonGroup>
                )}
                {callFirst && (
                  <button
                    className="btn btn-primary btn-block"
                    onClick={() => callAgain({ user: callFirst.user, displayName: callFirst.displayName })}
                    disabled={callingId !== null}
                  >
                    <PhoneIcon /> Call {callFirst.displayName}
                    {(callFirst.daysSince ?? 0) > 1 ? `, it's been ${callFirst.daysSince} days` : ''}
                  </button>
                )}
                <button className={`btn ${callFirst ? 'btn-ghost' : 'btn-primary'} btn-block`} onClick={start} disabled={creating}>
                  <PhoneIcon /> {creating ? 'Opening a room…' : 'Start a call'}
                </button>
              </div>
            ) : (
              <div className="call-start" aria-live="polite">
                <div className="card-title">
                  <h2 className="h2">{createdFor ? `Call ${createdFor}` : 'Your call code'}</h2>
                </div>
                <div className="code-big">{created}</div>
                <p className="faint">
                  {createdFor
                    ? `Send ${createdFor} the link, or read the code out on the phone`
                    : 'Share the link, or read the code out on the phone'}
                </p>
                <div className="btn-row">
                  <button className="btn btn-ghost" onClick={copy}>
                    {copied ? <CheckIcon /> : <CopyIcon />} {copied ? 'Copied' : 'Copy link'}
                  </button>
                  <button className="btn btn-ghost" onClick={share}>
                    <ShareIcon /> Share
                  </button>
                  <button className="btn btn-primary" onClick={() => onEnterCall(created)}>
                    Go to the call <ArrowIcon />
                  </button>
                </div>
              </div>
            )}

            <form className="join" onSubmit={join}>
              <div className="card-title">
                <h2 className="h2">Got a code?</h2>
              </div>
              <div className="input-row">
                <label htmlFor="join" className="sr-only">
                  Six letter call code
                </label>
                <input
                  id="join"
                  className="input code-input"
                  value={joinCode}
                  onChange={(e) => setJoinCode(cleanRoomCode(e.target.value))}
                  placeholder="KM7P4R"
                  autoCapitalize="characters"
                  autoComplete="off"
                  spellCheck={false}
                  inputMode="text"
                  enterKeyHint="go"
                />
                <button className="btn btn-ink" disabled={joinCode.length !== 6}>
                  Join call <ArrowIcon />
                </button>
              </div>
            </form>
          </div>
        </div>

        <div className="home-plans rise" style={{ ['--d' as string]: '0.095s' }}>
          <NextCall user={user} onOpenSchedules={onOpenSchedules} onEnterCall={onEnterCall} onRinging={onRinging} />
          <WeekPlanCard user={user} onOpenCalendar={onOpenSchedules} />
        </div>

        {streak && streak.nudges.length > 0 && (
          <div className="home-nudges rise" style={{ ['--d' as string]: '0.1s' }}>
            <NudgeList
              nudges={streak.nudges.slice(0, 1)}
              busy={callingId !== null}
              onCall={callAgain}
              onNote={onRecordNote ? (n) => onRecordNote({ user: n.user, displayName: n.displayName }) : undefined}
            />
          </div>
        )}
      </section>

      <aside className="home-side">
        <div className="panel hero-panel home-hero rise" style={{ ['--d' as string]: '0.06s' }}>
          <FamilyConstellation
            members={(family ?? []).map((m) => ({
              id: String(m.user.id),
              name: m.displayName,
              daysSince: m.daysSince,
              care: careByPerson.get(String(m.user.id))?.count ?? 0,
            }))}
            highlightId={litId}
            onHighlight={setLitId}
            onPick={(id) => onOpenFamily?.(id)}
          >
            <div className="hero-labels" aria-hidden="true">
              <span className="hero-label you">
                <small>You speak</small>
                <span lang={htmlLang(user.language)}>{nativeName(user.language)}</span>
              </span>
              <span className="hero-label them">
                <small>They hear</small>
                {shown ? (
                  <span lang={htmlLang(shown.user.language)}>{nativeName(shown.user.language)}</span>
                ) : (
                  <OtherLanguages mine={user.language} />
                )}
              </span>
            </div>
            {family?.length === 0 && (
              <div className="home-family-empty">
                <p>People you call show up here</p>
                {onAddFamily && <button type="button" className="btn btn-primary btn-sm" onClick={onAddFamily}>Invite family</button>}
              </div>
            )}
          </FamilyConstellation>
          <p className="sr-only">
            You speak {nativeName(user.language)}. Your family hears their own language.
          </p>
          <div className="voice-status">
            <span className={`dot ${user.voice_id ? 'live' : 'warn'}`} />
            <div className="voice-status-text">
              <strong>{user.voice_id ? 'Your voice is ready' : 'Using a standard voice'}</strong>
              <span className="faint">
                {user.voice_id ? 'Used to speak for you in calls, letters, wishes and voice notes. You can delete it.' : 'They hear you in a clear standard voice'}
              </span>
            </div>
            <button className="btn btn-ghost btn-sm" onClick={onRedoVoice}>
              {user.voice_id ? 'Re-record' : 'Set up'}
            </button>
          </div>
        </div>

        <button className="btn-link signout home-signout" onClick={onSignOut}>
          Not {user.name}? Start over
        </button>
      </aside>

      {onOpen && (
        <section className="card home-more rise" aria-labelledby="home-more-title" style={{ ['--d' as string]: '0.12s' }}>
          <h2 className="h2" id="home-more-title">
            Between calls
          </h2>
          <ul>
            {BETWEEN_CALLS.map(({ screen, name, about, Icon }) => (
              <li key={screen}>
                <button type="button" onClick={() => onOpen(screen)}>
                  <Icon />
                  <strong>{name}</strong>
                  <span className="muted small">
                    {screen === 'letters' && newLetters > 0
                      ? `${newLetters} new ${newLetters === 1 ? 'letter' : 'letters'} for you`
                      : about}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  )
}
