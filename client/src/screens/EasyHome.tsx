import { useEffect, useRef, useState, type FormEvent } from 'react'
import { cleanRoomCode, describeError, type User } from '../lib/api'
import { ContactRequests } from '../components/ContactRequests'
import { EasyContact } from '../components/EasyContact'
import { contactLink, contactsApi } from '../lib/contactsApi'
import { familyApi, type FamilyMember, type VoiceNote } from '../lib/familyApi'
import { audioUrl } from '../lib/api'
import { lettersApi, type Letter } from '../lib/careApi'
import { useTapAudio } from '../hooks/useTapAudio'
import { callAndRing, elderApi, formatNext, type Ring, type Schedule } from '../lib/elderApi'
import { easyT, type EasyKey } from '../lib/easyI18n'
import { htmlLang } from '../lib/languages'
import { initials } from '../components/Avatar'
import { PhoneIcon, PlayIcon, StopIcon } from '../components/Icons'
import { Bone, SkeletonGroup } from '../components/Skeleton'
import '../easy.css'

export const EASY_MAX_TILES = 4
export const EASY_MAX_NOTES = 3

/** Warm, high-contrast tile colours, picked by name so a person keeps theirs. */
const TILE_TONES = ['tone-a', 'tone-b', 'tone-c', 'tone-d']
export function toneFor(name: string): string {
  let h = 0
  for (const ch of name) h = (h * 31 + (ch.codePointAt(0) ?? 0)) >>> 0
  return TILE_TONES[h % TILE_TONES.length]
}

/**
 * Easy mode Home, for grandparents: up to four huge family tiles ("Call Aryan" in
 * their language), voice messages as big play buttons, the next planned call, and a
 * big code box. No 3D, no motion, no small print.
 */
export function EasyHome({
  user,
  onEnterCall,
  onRinging,
  onOpenSettings,
  link = null,
  onLinkUsed,
}: {
  user: User
  onEnterCall: (code: string) => void
  onRinging?: (ring: Ring, name: string) => void
  onOpenSettings: () => void
  /** From an opened contact link. */
  link?: string | null
  onLinkUsed?: () => void
}) {
  const lang = user.language
  const t = (key: EasyKey, name?: string) => easyT(lang, key, { name })
  const [family, setFamily] = useState<FamilyMember[] | null>(null)
  const [linkCopied, setLinkCopied] = useState(false)
  const [familyFailed, setFamilyFailed] = useState(false)
  const [tryAgain, setTryAgain] = useState(0)
  const [notes, setNotes] = useState<VoiceNote[]>([])
  const [next, setNext] = useState<Schedule | null>(null)
  const [callingId, setCallingId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [code, setCode] = useState('')
  const [playingId, setPlayingId] = useState<number | null>(null)
  const audio = useRef<HTMLAudioElement | null>(null)
  const [letters, setLetters] = useState<Letter[]>([])
  const letterAudio = useTapAudio<number>(() => setError(t('tryAgain')))

  useEffect(() => {
    let alive = true
    setFamilyFailed(false)
    familyApi.family(user.id).then(
      (f) => alive && setFamily(f),
      () => {
        if (!alive) return
        setFamily(null)
        setFamilyFailed(true)
      },
    )
    return () => {
      alive = false
    }
  }, [user.id, tryAgain])

  useEffect(() => {
    let alive = true
    familyApi.notes(user.id).then(
      (box) => alive && setNotes(box.inbox.filter((n) => n.audioUrl).slice(0, EASY_MAX_NOTES)),
      () => undefined,
    )
    lettersApi.list(user.id).then(
      (box) => alive && setLetters(box.inbox.filter((l) => !l.sealed && l.translation).slice(0, EASY_MAX_NOTES)),
      () => undefined,
    )
    elderApi.schedules(user.id).then(
      (s) => alive && setNext(s.next),
      () => undefined,
    )
    return () => {
      alive = false
    }
  }, [user.id])

  useEffect(
    () => () => {
      audio.current?.pause()
      audio.current = null
    },
    [],
  )

  const call = async (m: FamilyMember) => {
    const key = String(m.user.id)
    setCallingId(key)
    setError(null)
    try {
      const { code: room, ring } = await callAndRing(user.id, m.user.id)
      if (ring) onRinging?.(ring, m.displayName)
      onEnterCall(room)
    } catch (err) {
      setError(describeError(err))
    } finally {
      setCallingId(null)
    }
  }

  /** Reads a letter aloud. The voice is made on the first tap. */
  const playLetter = (l: Letter) => {
    audio.current?.pause()
    setPlayingId(null)
    if (letterAudio.playing === l.id) return letterAudio.stop()
    void letterAudio.play(l.id, async () => {
      try {
        return audioUrl(l.audioUrl) || audioUrl((await lettersApi.speak(l.id, user.id)).audioUrl) || null
      } catch {
        setError(t('tryAgain'))
        return null
      }
    })
    if (l.unread) {
      void lettersApi.markRead(l.id, user.id).catch(() => undefined)
      setLetters((list) => list.map((x) => (x.id === l.id ? { ...x, unread: false } : x)))
    }
  }

  const play = (n: VoiceNote) => {
    letterAudio.stop()
    const src = audioUrl(n.audioUrl)
    if (!src) return
    if (playingId === n.id) {
      audio.current?.pause()
      setPlayingId(null)
      return
    }
    audio.current?.pause()
    const el = new Audio(src)
    audio.current = el
    el.onended = () => setPlayingId((cur) => (cur === n.id ? null : cur))
    setPlayingId(n.id)
    el.play().catch(() => setPlayingId(null))
    if (n.unread) {
      void familyApi.markRead(n.id, user.id).catch(() => undefined)
      setNotes((list) => list.map((x) => (x.id === n.id ? { ...x, unread: false } : x)))
    }
  }

  const sendLink = async () => {
    try {
      const url = contactLink(await contactsApi.myLink())
      if (navigator.share) await navigator.share({ title: 'Saath', url })
      else {
        await navigator.clipboard.writeText(url)
        setLinkCopied(true)
      }
    } catch (err) {
      // AbortError: they closed the share sheet.
      if (!(err instanceof DOMException && err.name === 'AbortError')) setError(t('tryAgain'))
    }
  }

  const join = (e: FormEvent) => {
    e.preventDefault()
    const c = cleanRoomCode(code)
    if (c.length === 6) onEnterCall(c)
  }

  const tiles = (family ?? []).slice(0, EASY_MAX_TILES)

  return (
    <div className="easy-home" lang={htmlLang(lang)}>
      <header className="easy-head">
        <p className="easy-hello">{t('hello')},</p>
        <h1 className="easy-name">{user.name}</h1>
      </header>

      {error && (
        <div className="easy-error" role="alert">
          <p>{error}</p>
          <button type="button" className="easy-small-btn" onClick={() => setError(null)}>
            OK
          </button>
        </div>
      )}

      {link && onLinkUsed ? (
        <EasyContact link={link} lang={lang} onDone={onLinkUsed} onSaved={() => setTryAgain((n) => n + 1)} />
      ) : (
        <ContactRequests lang={lang} onAccepted={() => setTryAgain((n) => n + 1)} />
      )}

      {next && (
        <section className="easy-next" aria-label={t('nextCall')}>
          <p className="easy-label">{t('nextCall')}</p>
          <p className="easy-next-line">
            <strong>{next.displayName}</strong> · {formatNext(next.nextAt)}
          </p>
        </section>
      )}

      <section className="easy-family" aria-label={t('family')}>
        <h2 className="easy-label">{t('family')}</h2>
        {family === null && !familyFailed && (
          <SkeletonGroup label={t('loading')} className="easy-family-loading">
            <ul className="easy-tiles" data-count="2">
              {[0, 1].map((i) => <li key={i}><Bone h="210px" /></li>)}
            </ul>
          </SkeletonGroup>
        )}
        {familyFailed && (
          <button type="button" className="easy-small-btn" onClick={() => setTryAgain((n) => n + 1)}>
            {t('tryAgain')}
          </button>
        )}
        {family && family.length === 0 && <p className="easy-muted">{t('noFamily')}</p>}
        {tiles.length > 0 && (
          <ul className="easy-tiles" data-count={tiles.length}>
            {tiles.map((m) => {
              const busy = callingId === String(m.user.id)
              return (
                <li key={String(m.user.id)}>
                  <button
                    type="button"
                    className={`easy-tile ${toneFor(m.displayName)}`}
                    onClick={() => call(m)}
                    disabled={callingId !== null}
                    aria-busy={busy || undefined}
                  >
                    <span className="easy-avatar" aria-hidden="true">
                      {initials(m.displayName)}
                    </span>
                    <span className="easy-tile-name">{m.displayName}</span>
                    <span className="easy-tile-action">
                      <PhoneIcon width={28} height={28} />
                      {busy ? t('calling', m.displayName) : t('call', m.displayName)}
                    </span>
                  </button>
                </li>
              )
            })}
          </ul>
        )}
        <button type="button" className="easy-small-btn" aria-live="polite" onClick={() => void sendLink()}>
          {t(linkCopied ? 'copied' : 'sendLink')}
        </button>
      </section>

      <section className="easy-notes" aria-label={t('voiceNotes')}>
        <h2 className="easy-label">{t('voiceNotes')}</h2>
        {notes.length === 0 && letters.length === 0 ? (
          <p className="easy-muted">{t('noNotes')}</p>
        ) : (
          <ul className="easy-note-list">
            {notes.map((n) => {
              const from = n.sender?.name ?? ''
              const playing = playingId === n.id
              return (
                <li key={n.id}>
                  <button
                    type="button"
                    className={`easy-note${n.unread ? ' unread' : ''}`}
                    onClick={() => play(n)}
                    aria-pressed={playing}
                  >
                    <span className="easy-note-icon" aria-hidden="true">
                      {playing ? <StopIcon width={30} height={30} /> : <PlayIcon width={30} height={30} />}
                    </span>
                    <span className="easy-note-text">
                      <strong>{t('from', from)}</strong>
                      {n.translation && <span className="easy-note-words">{n.translation}</span>}
                    </span>
                  </button>
                </li>
              )
            })}
            {letters.map((l) => {
              const playing = letterAudio.playing === l.id
              return (
                <li key={`letter-${l.id}`}>
                  <button
                    type="button"
                    className={`easy-note${l.unread ? ' unread' : ''}`}
                    onClick={() => playLetter(l)}
                    aria-pressed={playing}
                  >
                    <span className="easy-note-icon" aria-hidden="true">
                      {playing ? <StopIcon width={30} height={30} /> : <PlayIcon width={30} height={30} />}
                    </span>
                    <span className="easy-note-text">
                      <strong>{t('from', l.sender?.name ?? '')}</strong>
                      <span className="easy-note-words">{l.preview}</span>
                    </span>
                  </button>
                </li>
              )
            })}
          </ul>
        )}
      </section>

      <form className="easy-join" onSubmit={join}>
        <label htmlFor="easy-code" className="easy-label">
          {t('haveCode')}
        </label>
        <div className="easy-join-row">
          <input
            id="easy-code"
            className="easy-code"
            value={code}
            onChange={(e) => setCode(cleanRoomCode(e.target.value))}
            placeholder="KM7P4R"
            autoCapitalize="characters"
            autoComplete="off"
            spellCheck={false}
            inputMode="text"
            lang="en"
          />
          <button type="submit" className="easy-join-btn" disabled={cleanRoomCode(code).length !== 6}>
            {t('join')}
          </button>
        </div>
      </form>

      <button type="button" className="easy-small-btn easy-settings" onClick={onOpenSettings}>
        {t('settings')}
      </button>
    </div>
  )
}
