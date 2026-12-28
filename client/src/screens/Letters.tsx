import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { MicError } from '../audio/recorder'
import { audioUrl, describeError, type Id, type User } from '../lib/api'
import { LETTER_MAX_SECONDS, lettersApi, type Letter, type LetterBox } from '../lib/careApi'
import { agoText, daysSinceIso, familyApi, type FamilyMember } from '../lib/familyApi'
import { clock, LetterRecorder, type LetterTake } from '../lib/letterRecorder'
import { htmlLang, nativeName } from '../lib/languages'
import { AiVoice } from '../components/AiVoice'
import { Avatar } from '../components/Avatar'
import { EmptyState, Tiles } from '../components/EmptyState'
import { jugnuOpen } from '../components/Jugnu'
import { LetterEnvelope } from '../components/LetterEnvelope'
import { letterPoseFor } from '../three/depth'
import { Notice } from '../components/Notice'
import { OpenOnPicker, openDayText } from '../components/OpenOnPicker'
import { ProgressRing } from '../components/ProgressRing'
import { SealedLetter } from '../components/SealedLetter'
import { Bone, SkeletonGroup } from '../components/Skeleton'
import { BackIcon, CheckIcon, MicIcon, RedoIcon, SpeakerIcon, StopIcon, TranslateIcon } from '../components/Icons'
import { onTabListKey } from '../hooks/tabKeys'
import { useTapAudio } from '../hooks/useTapAudio'
import '../care.css'
import { track } from '../lib/analytics'

type Tab = 'inbox' | 'sent' | 'write'
type Phase = 'pick' | 'ready' | 'recording' | 'review' | 'sending' | 'sent'

function LetterItem({
  letter,
  mine,
  open,
  playing,
  loadingAudio,
  onOpen,
  onListen,
}: {
  letter: Letter
  mine: boolean
  open: boolean
  playing: boolean
  loadingAudio: boolean
  onOpen: () => void
  onListen: () => void
}) {
  if (letter.sealed && !mine) return <SealedLetter letter={letter} />
  const other = mine ? letter.recipient : letter.sender
  const sameText = letter.text.trim() === letter.translation.trim()
  return (
    <li className={`letter${letter.unread && !mine ? ' unread' : ''}${open ? ' open' : ''}`}>
      <button type="button" className="letter-head" data-letter={letter.id} onClick={onOpen} aria-expanded={open}>
        <Avatar name={other?.name} them={!mine} />
        <span className="letter-who">
          <strong>{mine ? `To ${other?.name ?? 'someone'}` : `From ${other?.name ?? 'someone'}`}</strong>
          <span className="faint mono">
            {agoText(daysSinceIso(letter.createdAt))}
            {letter.durationS > 0 && ` · ${clock(letter.durationS)} spoken`}
            {letter.sealed && ` · opens ${openDayText(letter.opensAt)}`}
          </span>
        </span>
        {letter.unread && !mine && <span className="unread-dot" role="img" aria-label="New" />}
      </button>
      {!open && (
        <p className="letter-preview" lang={htmlLang(letter.targetLanguage)}>
          {letter.preview}
        </p>
      )}
      {open && (
        <div className="letter-body">
          <div className="letter-paper" lang={htmlLang(letter.targetLanguage)}>
            {letter.translation.split(/\n{2,}/).map((p, i) => (
              <p key={i}>{p}</p>
            ))}
          </div>
          {!sameText && (
            <details className="letter-original">
              <summary>
                {mine ? 'What you said' : 'In their words'} ({nativeName(letter.sourceLanguage)})
              </summary>
              <div lang={htmlLang(letter.sourceLanguage)}>
                {letter.text.split(/\n{2,}/).map((p, i) => (
                  <p key={i}>{p}</p>
                ))}
              </div>
            </details>
          )}
          {letter.degraded && (
            <p className="faint letter-note">Some parts are shown as heard, without tidying.</p>
          )}
          <div className="btn-row">
            <button type="button" className="btn btn-ghost btn-sm" onClick={onListen} disabled={loadingAudio} aria-pressed={playing}>
              {playing ? <StopIcon /> : <SpeakerIcon width={16} height={16} />}{' '}
              {loadingAudio ? 'Getting the voice ready…' : playing ? 'Stop' : mine ? 'Hear what they hear' : 'Read it to me'}
            </button>
          </div>
          {letter.voice === 'cloned' && (
            <p className="faint letter-note">
              <AiVoice voice={letter.voice} full />
            </p>
          )}
        </div>
      )}
    </li>
  )
}

/**
 * Voice letters: speak for up to five minutes, Sarvam Dictate writes it up cleanly,
 * and it arrives in the other person's language with a "Read it to me" button.
 */
/** Open on the Write tab for one person: by user id, or by the call just had with them. */
export interface WriteTo {
  userId?: Id | null
  roomCode?: string | null
}

export function Letters({ user, onBack, writeTo }: { user: User; onBack: () => void; writeTo?: WriteTo }) {
  const [tab, setTab] = useState<Tab>(writeTo ? 'write' : 'inbox')
  const [box, setBox] = useState<LetterBox | null>(null)
  const [family, setFamily] = useState<FamilyMember[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const { playing, play, stop: stopAudio } = useTapAudio<number>(setError)
  const [openId, setOpenId] = useState<number | null>(null)
  const [loadingAudio, setLoadingAudio] = useState<number | null>(null)

  // Writing
  const [to, setTo] = useState<FamilyMember | null>(null)
  const [phase, setPhase] = useState<Phase>('pick')
  const [seconds, setSeconds] = useState(0)
  const [level, setLevel] = useState(0)
  const [take, setTake] = useState<LetterTake | null>(null)
  const [sent, setSent] = useState<Letter | null>(null)
  const [openOn, setOpenOn] = useState('')
  const recorder = useMemo(() => new LetterRecorder(), [])
  const [loadError, setLoadError] = useState<string | null>(null)
  const [loadTry, setLoadTry] = useState(0)
  // The person to write to is picked once, on the first family load.
  const preset = useRef(writeTo)

  useEffect(() => {
    let alive = true
    setLoadError(null)
    lettersApi.list(user.id).then(
      (b) => alive && setBox(b),
      (err) => {
        if (alive) setLoadError(describeError(err))
      },
    )
    familyApi.family(user.id).then(
      (f) => {
        if (!alive) return
        setFamily(f)
        const want = preset.current
        if (want) {
          preset.current = undefined
          const pick = f.find((m) =>
            want.userId != null ? String(m.user.id) === String(want.userId) : !!want.roomCode && m.lastRoomCode === want.roomCode,
          )
          if (pick) {
            setTo(pick)
            setPhase('ready')
          }
        }
      },
      () => alive && setFamily([]),
    )
    return () => {
      alive = false
    }
  }, [user.id, loadTry])

  // Leaving the screen releases the microphone.
  useEffect(() => () => recorder.close(), [recorder])

  useEffect(() => {
    recorder.onTick = setSeconds
    recorder.onLevel = setLevel
    recorder.onLimit = (t) => {
      setTake(t)
      setPhase('review')
    }
  }, [recorder])

  const markRead = useCallback(
    async (letter: Letter) => {
      setBox((b) =>
        b
          ? { ...b, unread: Math.max(0, b.unread - 1), inbox: b.inbox.map((l) => (l.id === letter.id ? { ...l, unread: false } : l)) }
          : b,
      )
      try {
        await lettersApi.markRead(letter.id, user.id)
      } catch {
        /* the dot comes back next time */
      }
    },
    [user.id],
  )

  const openedAt = useRef(-Infinity)
  const openLetter = (letter: Letter, mine: boolean) => {
    if (openId === letter.id) {
      // A second tap while Jugnu is on his way opens the letter, and must not close it again.
      if (performance.now() - openedAt.current > 500) setOpenId(null)
      return
    }
    jugnuOpen(
      `[data-letter="${letter.id}"]`,
      () => {
        openedAt.current = performance.now()
        setOpenId(letter.id)
        if (!mine && letter.unread) void markRead(letter)
      },
      { onTap: 'finish' },
    )
  }

  const listen = (letter: Letter) => {
    if (playing === letter.id) return stopAudio()
    void play(letter.id, audioUrl(letter.audioUrl) || (() => fetchVoice(letter)))
  }

  const fetchVoice = async (letter: Letter) => {
    setLoadingAudio(letter.id)
    try {
      const r = await lettersApi.speak(letter.id, user.id)
      const patch = (l: Letter) => (l.id === letter.id ? { ...l, audioUrl: r.audioUrl, voice: r.voice } : l)
      setBox((b) => b && { ...b, inbox: b.inbox.map(patch), sent: b.sent.map(patch) })
      return audioUrl(r.audioUrl) || null
    } catch (err) {
      setError(describeError(err))
      return null
    } finally {
      setLoadingAudio(null)
    }
  }

  const startRecording = async () => {
    if (stopping.current) return
    setError(null)
    setSeconds(0)
    try {
      await recorder.start()
      setPhase('recording')
    } catch (err) {
      setError(err instanceof MicError ? err.message : describeError(err))
    }
  }

  const stopping = useRef(false)
  const stopRecording = async () => {
    // A second tap while the last part is being finished must not start a new recording.
    if (stopping.current) return
    stopping.current = true
    const t = await recorder.stop().finally(() => {
      stopping.current = false
    })
    if (!t || t.seconds < 1) {
      setError('That was very short. Press record and speak your letter.')
      setPhase('ready')
      return
    }
    setTake(t)
    setPhase('review')
  }

  const send = async () => {
    if (!take || !to) return
    setPhase('sending')
    setError(null)
    try {
      const letter = await lettersApi.send(user.id, to.user.id, take.parts, openOn)
      setSent(letter)
      setBox((b) => b && { ...b, sent: [letter, ...b.sent] })
      setPhase('sent')
      track('letter_sent')
    } catch (err) {
      setError(describeError(err))
      setPhase('review')
    }
  }

  const resetWrite = () => {
    recorder.cancel()
    setTake(null)
    setSent(null)
    setOpenOn('')
    setSeconds(0)
    setPhase(to ? 'ready' : 'pick')
  }

  const list = box ? (tab === 'inbox' ? box.inbox : tab === 'sent' ? box.sent : null) : null
  const progress = seconds / LETTER_MAX_SECONDS
  // the paper fills with lines over the first minute of speaking; an opened letter is already written
  const written = tab === 'write' ? Math.min(1, seconds / 60) : 1

  return (
    <div className="letters-screen">
      <button type="button" className="btn-link back" onClick={onBack}>
        <BackIcon /> Back
      </button>
      <header className="page-head letters-head">
        <div className="letters-head-copy">
          <h1 className="display">
            Voice <em>letters</em>
          </h1>
          <p className="muted">
            Some things need more than a call. Speak for up to five minutes; Saath writes it up neatly and it arrives in
            their language, ready to be read or heard.
          </p>
        </div>
        <LetterEnvelope pose={letterPoseFor(tab, phase, list?.some((l) => l.id === openId) ? openId : null)} written={written} />
      </header>

      {error && <Notice onClose={() => setError(null)}>{error}</Notice>}

      <div className="notes-tabs" role="tablist" aria-label="Letters" onKeyDown={onTabListKey}>
        {(['inbox', 'sent', 'write'] as Tab[]).map((t) => (
          <button
            key={t}
            type="button"
            role="tab"
            id={`letters-tab-${t}`}
            aria-controls="letters-panel"
            aria-selected={tab === t}
            tabIndex={tab === t ? 0 : -1}
            // While a letter is being recorded or sent, stay on it: the microphone is still on.
            disabled={t !== 'write' && (phase === 'recording' || phase === 'sending')}
            title={t !== 'write' && phase === 'recording' ? 'Stop recording first' : undefined}
            className={`notes-tab${tab === t ? ' active' : ''}`}
            onClick={() => setTab(t)}
          >
            {t === 'inbox' ? `Inbox${box?.unread ? ` (${box.unread})` : ''}` : t === 'sent' ? 'Sent' : 'Write a letter'}
          </button>
        ))}
      </div>

      <div className="tab-panel" role="tabpanel" id="letters-panel" aria-labelledby={`letters-tab-${tab}`}>
      {tab !== 'write' &&
        (!list && loadError ? (
          <Notice onRetry={() => setLoadTry((n) => n + 1)}>Your letters didn't load. {loadError}</Notice>
        ) : !list ? (
          <SkeletonGroup label="Loading letters…" className="letter-list card">
            {[0, 1, 2].map((i) => <div className="letter" key={i}><div className="letter-head"><Bone w="44px" h="44px" round /><span className="letter-who"><Bone w="45%" h="1em" /><Bone w="34%" h="0.8em" /></span></div><Bone w="82%" h="1em" /></div>)}
          </SkeletonGroup>
        ) : list.length === 0 ? (
          <>
          <EmptyState
            art="notes"
            aside={
              <article className="page-example letter-example" aria-label="Example voice letter">
                <div>
                  <span className="page-example-label">You say, in English</span>
                  <p>“Nani, I got the job! I start on Monday. I wish you were here to celebrate.”</p>
                </div>
                <div className="letter-example-them">
                  <span className="page-example-label">Nani reads, in Hindi</span>
                  <p lang="hi">“नानी, मुझे नौकरी मिल गई! सोमवार से शुरू है। काश आप यहाँ जश्न मनाने के लिए होतीं।”</p>
                </div>
              </article>
            }
            action={
              <button type="button" className="btn btn-primary" onClick={() => setTab('write')}>
                <MicIcon /> Write a letter
              </button>
            }
          >
            <p>{tab === 'inbox' ? 'No letters yet. When family writes to you, they show up here.' : "You haven't written a letter yet."}</p>
          </EmptyState>
          <Tiles
            label="How a letter works"
            items={[
              { icon: <MicIcon />, title: 'Just speak', text: 'Up to five minutes, in your own language.' },
              { icon: <TranslateIcon />, title: 'Saath writes it up', text: 'Tidied and put into their language.' },
              { icon: <SpeakerIcon />, title: 'They read or listen', text: 'Now, or on a day you choose, like a birthday.' },
            ]}
          />
          </>
        ) : (
          <ul className="letter-list card">
            {list.map((l) => (
              <LetterItem
                key={l.id}
                letter={l}
                mine={tab === 'sent'}
                open={openId === l.id}
                playing={playing === l.id}
                loadingAudio={loadingAudio === l.id}
                onOpen={() => openLetter(l, tab === 'sent')}
                onListen={() => void listen(l)}
              />
            ))}
          </ul>
        ))}

      {tab === 'write' && (
        <section className="card letter-write" aria-live="polite">
          {phase === 'pick' || !to ? (
            <>
              <h2 className="h2">Who is it for?</h2>
              {family === null ? (
                <SkeletonGroup label="Loading family…" className="skeleton-people">
                  {[0, 1].map((i) => <div className="chip-btn letter-to-chip skeleton-person" key={i}><Bone w="36px" h="36px" round /><Bone w="5em" h="0.9em" /><Bone w="3em" h="0.75em" /></div>)}
                </SkeletonGroup>
              ) : family.length === 0 ? (
                <p className="faint">Letters go to people you've called. Make your first call, then write to them here.</p>
              ) : (
                <div className="letter-to">
                  {family.map((f) => (
                    <button
                      key={String(f.user.id)}
                      type="button"
                      className="chip-btn letter-to-chip"
                      onClick={() => {
                        setTo(f)
                        setPhase('ready')
                      }}
                    >
                      <Avatar name={f.displayName} them /> {f.displayName}
                      <span className="faint" lang={htmlLang(f.user.language)}>
                        {nativeName(f.user.language)}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </>
          ) : (
            <>
              <div className="letter-write-head">
                <p>
                  To <strong>{to.displayName}</strong>, in{' '}
                  <span lang={htmlLang(to.user.language)}>{nativeName(to.user.language)}</span>
                </p>
                {(phase === 'ready' || phase === 'review') && (
                  <button
                    type="button"
                    className="btn-link"
                    onClick={() => {
                      resetWrite()
                      setTo(null)
                      setPhase('pick')
                    }}
                  >
                    Change
                  </button>
                )}
              </div>

              {(phase === 'ready' || phase === 'recording') && (
                <div className="letter-stage">
                  <div className="letter-ring" style={{ ['--level' as string]: level }}>
                    <ProgressRing size={168} stroke={6} progress={progress} warn={progress > 0.9} />
                    <button
                      type="button"
                      className={`letter-rec${phase === 'recording' ? ' on' : ''}`}
                      onClick={() => void (phase === 'recording' ? stopRecording() : startRecording())}
                      aria-label={phase === 'recording' ? 'Stop recording' : `Start recording a letter to ${to.displayName}`}
                    >
                      {phase === 'recording' ? <StopIcon /> : <MicIcon />}
                    </button>
                  </div>
                  <p className="letter-clock mono" aria-live="off">
                    {clock(seconds)} <span className="faint">/ {clock(LETTER_MAX_SECONDS)}</span>
                  </p>
                  <p className="faint">
                    {phase === 'recording'
                      ? 'Speak naturally. Pauses are fine. Press stop when you are done.'
                      : 'Press the button and talk as if you were writing to them.'}
                  </p>
                </div>
              )}

              {(phase === 'review' || phase === 'sending') && take && (
                <div className="letter-review">
                  <p>
                    <strong>{clock(take.seconds)}</strong> <span className="muted">recorded</span>
                  </p>
                  <OpenOnPicker
                    user={user}
                    to={to.user}
                    toName={to.displayName}
                    value={openOn}
                    disabled={phase === 'sending'}
                    onChange={setOpenOn}
                  />
                  <div className="btn-row">
                    <button type="button" className="btn btn-ghost" onClick={resetWrite} disabled={phase === 'sending'}>
                      <RedoIcon /> Record again
                    </button>
                    <button type="button" className="btn btn-primary" onClick={() => void send()} disabled={phase === 'sending'}>
                      {phase === 'sending' ? 'Writing it up and translating…' : `Send to ${to.displayName}`}
                    </button>
                  </div>
                </div>
              )}

              {phase === 'sent' && sent && (
                <div className="letter-sent">
                  <p className="record-sent-title">
                    <CheckIcon width={20} height={20} /> {sent.sealed ? `Sealed for ${to.displayName} until ${openDayText(sent.opensAt)}` : `Sent to ${to.displayName}`}
                  </p>
                  <div className="letter-paper" lang={htmlLang(sent.targetLanguage)}>
                    {sent.translation.split(/\n{2,}/).map((p, i) => (
                      <p key={i}>{p}</p>
                    ))}
                  </div>
                  {sent.text !== sent.translation && (
                    <details className="letter-original">
                      <summary>What you said</summary>
                      <div lang={htmlLang(sent.sourceLanguage)}>{sent.text}</div>
                    </details>
                  )}
                  <div className="btn-row">
                    <button type="button" className="btn btn-ghost" onClick={resetWrite}>
                      Write another
                    </button>
                    <button
                      type="button"
                      className="btn btn-primary"
                      onClick={() => {
                        resetWrite()
                        setTab('sent')
                      }}
                    >
                      Done
                    </button>
                  </div>
                </div>
              )}
            </>
          )}
        </section>
      )}
      </div>
    </div>
  )
}
