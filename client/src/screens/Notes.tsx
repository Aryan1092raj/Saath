import { useCallback, useEffect, useRef, useState } from 'react'
import { audioUrl, describeError, type User } from '../lib/api'
import {
  agoText,
  daysSinceIso,
  familyApi,
  type FamilyMember,
  type NoteTarget,
  type NotesBox,
  type VoiceNote,
} from '../lib/familyApi'
import { htmlLang, nativeName } from '../lib/languages'
import { AiVoice } from '../components/AiVoice'
import { Avatar } from '../components/Avatar'
import { Notice } from '../components/Notice'
import { Bone, SkeletonGroup } from '../components/Skeleton'
import { EmptyState } from '../components/EmptyState'
import { VoiceDisc } from '../components/VoiceDisc'
import { prefersReducedMotion } from '../three/support'
import { BackIcon, MicIcon, PlayIcon, StopIcon } from '../components/Icons'
import { onTabListKey } from '../hooks/tabKeys'
import '../family.css'

type Tab = 'inbox' | 'sent'

function NoteItem({
  note,
  mine,
  playing,
  onPlay,
  onReply,
}: {
  note: VoiceNote
  mine: boolean
  playing: boolean
  onPlay: () => void
  onReply?: () => void
}) {
  const other = mine ? note.recipient : note.sender
  const when = agoText(daysSinceIso(note.createdAt))
  return (
    <li className={`note${note.unread && !mine ? ' unread' : ''}${playing ? ' playing' : ''}`}>
      <div className="note-head">
        <span className="note-avatar">
          <Avatar name={other?.name} them={!mine} />
          {playing && <VoiceDisc mine={mine} />}
        </span>
        <div className="note-who">
          <strong>{mine ? `To ${other?.name ?? 'someone'}` : (other?.name ?? 'Someone')}</strong>
          <span className="faint mono">
            {when}
            {note.durationS > 0 && ` · ${note.durationS.toFixed(0)} s`}
            {note.voice === 'cloned' && ' · in their voice · '}
            <AiVoice voice={note.voice} />
          </span>
        </div>
        {note.unread && !mine && <span className="unread-dot" role="img" aria-label="New" />}
      </div>
      <p className="note-translation" lang={htmlLang(note.targetLanguage)}>
        {note.translation}
      </p>
      {note.transcript !== note.translation && (
        <p className="note-original faint">
          <span className="note-original-label">{mine ? 'You said' : 'They said'}</span>{' '}
          <span lang={htmlLang(note.sourceLanguage)}>{note.transcript}</span>
        </p>
      )}
      <div className="btn-row">
        {note.audioUrl && (
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={onPlay}
            aria-pressed={playing}
            data-cursor={playing ? 'Stop' : 'Play'}
          >
            {playing ? <StopIcon /> : <PlayIcon />} {playing ? 'Stop' : `Play in ${nativeName(note.targetLanguage)}`}
          </button>
        )}
        {onReply && (
          <button type="button" className="btn btn-primary btn-sm" onClick={onReply}>
            <MicIcon /> Reply
          </button>
        )}
      </div>
    </li>
  )
}

/** Translated voice notes: the inbox, what you sent, and a way to send a new one. */
export function Notes({
  user,
  onBack,
  onRecord,
}: {
  user: User
  onBack: () => void
  onRecord: (to: NoteTarget) => void
}) {
  const [box, setBox] = useState<NotesBox | null>(null)
  const [family, setFamily] = useState<FamilyMember[]>([])
  const [tab, setTab] = useState<Tab>('inbox')
  /** From an empty list: jump to the "Send a note" picker. */
  const toSend = () => {
    const first = document.querySelector<HTMLButtonElement>('.notes-new .chip-btn')
    first?.scrollIntoView?.({ behavior: prefersReducedMotion() ? 'auto' : 'smooth', block: 'center' })
    first?.focus({ preventScroll: true })
  }
  const [error, setError] = useState<string | null>(null)
  const [playing, setPlaying] = useState<number | null>(null)
  const audio = useRef<HTMLAudioElement | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [loadTry, setLoadTry] = useState(0)

  useEffect(() => {
    let alive = true
    setLoadError(null)
    familyApi.notes(user.id).then(
      (b) => alive && setBox(b),
      (err) => {
        if (alive) setLoadError(describeError(err))
      },
    )
    familyApi.family(user.id).then(
      (f) => alive && setFamily(f),
      () => undefined,
    )
    return () => {
      alive = false
    }
  }, [user.id, loadTry])

  // Stop a playing note when leaving the screen.
  useEffect(
    () => () => {
      audio.current?.pause()
      audio.current = null
    },
    [],
  )

  const markRead = useCallback(
    async (note: VoiceNote) => {
      setBox((b) =>
        b
          ? {
              ...b,
              unread: Math.max(0, b.unread - 1),
              inbox: b.inbox.map((n) => (n.id === note.id ? { ...n, unread: false } : n)),
            }
          : b,
      )
      try {
        await familyApi.markRead(note.id, user.id)
      } catch {
        /* the badge comes back next time; nothing else to do */
      }
    },
    [user.id],
  )

  const play = (note: VoiceNote, mine: boolean) => {
    if (playing === note.id) {
      audio.current?.pause()
      setPlaying(null)
      return
    }
    const src = audioUrl(note.audioUrl)
    if (!src) return
    audio.current?.pause()
    const a = new Audio(src)
    audio.current = a
    a.onended = () => setPlaying((p) => (p === note.id ? null : p))
    a.onerror = () => {
      setPlaying(null)
      setError("Couldn't play that note. Please try again.")
    }
    setPlaying(note.id)
    try {
      void a.play()?.catch(() => setPlaying(null))
    } catch {
      setPlaying(null)
    }
    if (!mine && note.unread) void markRead(note)
  }

  const list = box ? (tab === 'inbox' ? box.inbox : box.sent) : null

  return (
    <div className="notes-screen">
      <button type="button" className="btn-link back" onClick={onBack}>
        <BackIcon /> Home
      </button>
      <header className="page-head notes-head">
        <h1 className="display">
          Voice notes{' '}
          <em className="shimmer" data-text="for busy days">
            for busy days
          </em>
        </h1>
        <p className="muted">Leave a message in your language. They hear it in theirs{user.voice_id ? ', in your voice' : ''}.</p>
      </header>

      {error && <Notice onClose={() => setError(null)}>{error}</Notice>}

      {family.length > 0 && (
        <section className="card notes-new" aria-labelledby="new-note-title">
          <div className="card-title">
            <h2 className="h2" id="new-note-title">
              Send a note
            </h2>
          </div>
          <div className="chips">
            {family.map((m) => (
              <button
                type="button"
                key={String(m.user.id)}
                className="chip chip-btn"
                onClick={() => onRecord({ user: m.user, displayName: m.displayName })}
              >
                <MicIcon width={14} height={14} /> {m.displayName}
              </button>
            ))}
          </div>
        </section>
      )}

      <div className="notes-tabs" role="tablist" aria-label="Voice notes" onKeyDown={onTabListKey}>
        <button
          type="button"
          role="tab"
          id="notes-tab-inbox"
          aria-controls="notes-panel"
          tabIndex={tab === 'inbox' ? 0 : -1}
          aria-selected={tab === 'inbox'}
          className={`notes-tab${tab === 'inbox' ? ' active' : ''}`}
          onClick={() => setTab('inbox')}
        >
          Inbox {box && box.unread > 0 && <span className="unread-badge">{box.unread}</span>}
        </button>
        <button
          type="button"
          role="tab"
          id="notes-tab-sent"
          aria-controls="notes-panel"
          tabIndex={tab === 'sent' ? 0 : -1}
          aria-selected={tab === 'sent'}
          className={`notes-tab${tab === 'sent' ? ' active' : ''}`}
          onClick={() => setTab('sent')}
        >
          Sent
        </button>
      </div>

      <section className="card notes-list-card" role="tabpanel" id="notes-panel" aria-labelledby={`notes-tab-${tab}`}>
        {list === null && loadError && (
          <Notice onRetry={() => setLoadTry((n) => n + 1)}>Your voice notes didn't load. {loadError}</Notice>
        )}
        {list === null && !loadError && <SkeletonGroup label="Loading voice notes…" className="note-list">
          {[0, 1, 2].map((i) => <div className="note" key={i}><div className="note-head"><Bone w="44px" h="44px" round /><div className="note-who"><Bone w="42%" h="1em" /><Bone w="30%" h="0.8em" /></div></div><Bone w="88%" h="1em" /><Bone w="72%" h="1em" /></div>)}
        </SkeletonGroup>}
        {list?.length === 0 && (
          <EmptyState
            art="notes"
            aside={
              <article className="page-example note-example" aria-label="Example voice note">
                <span className="page-example-label">Example</span>
                <p>“Just checking in. Call when you have a moment.”</p>
                <span className="faint">A note is translated into their language.</span>
              </article>
            }
            action={
              family.length > 0 ? (
                <button type="button" className="btn btn-ghost btn-sm" onClick={toSend}>
                  <MicIcon width={16} height={16} /> Send a note
                </button>
              ) : (
                <button type="button" className="btn btn-ghost btn-sm" onClick={onBack}>
                  Go to Home
                </button>
              )
            }
          >
            <p className="muted">
              {tab === 'inbox'
                ? 'No notes yet. When family leaves you one, it shows up here in your language.'
                : family.length > 0
                  ? "You haven't sent a note yet. Pick someone above."
                  : 'Call someone first. Then you can leave them voice notes too.'}
            </p>
          </EmptyState>
        )}
        {list && list.length > 0 && (
          <ul className="note-list">
            {list.map((n) => {
              const mine = tab === 'sent'
              const sender = n.sender
              return (
                <NoteItem
                  key={n.id}
                  note={n}
                  mine={mine}
                  playing={playing === n.id}
                  onPlay={() => play(n, mine)}
                  onReply={
                    !mine && sender
                      ? () => {
                          const fam = family.find((f) => String(f.user.id) === String(sender.id))
                          onRecord({ user: sender, displayName: fam?.displayName ?? sender.name, replyToId: n.id })
                        }
                      : undefined
                  }
                />
              )
            })}
          </ul>
        )}
      </section>
    </div>
  )
}
