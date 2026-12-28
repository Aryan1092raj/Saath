import { useEffect, useState } from 'react'
import { audioUrl, describeError, type Id, type User } from '../lib/api'
import { countsText, memoryBookApi, type BookItem, type BookKind, type BookMonth, type MemoryBook as Book, type MonthRecap } from '../lib/memoryBookApi'
import { htmlLang } from '../lib/languages'
import { useTapAudio } from '../hooks/useTapAudio'
import { Keepsake3D } from '../components/Keepsake3D'
import { Avatar } from '../components/Avatar'
import { BookSearch } from '../components/BookSearch'
import { EmptyState } from '../components/EmptyState'
import { Notice } from '../components/Notice'
import { Bone, SkeletonGroup } from '../components/Skeleton'
import { BackIcon, MemoryIcon, RedoIcon, SpeakerIcon, SparkIcon, StopIcon } from '../components/Icons'
import { KindIcon, OccasionIcon } from '../components/OccasionIcon'
import '../wishes.css'

function dayText(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })
}

function BookCard({
  item,
  playing,
  onPlay,
}: {
  item: BookItem
  playing: boolean
  onPlay: (item: BookItem) => void
}) {
  // A photo whose file is gone (or still on its way) shows the placeholder instead of a broken image.
  const [broken, setBroken] = useState(false)
  return (
    <article className={`book-item kind-${item.kind}`} aria-label={item.title} data-tilt-card>
      <span className="book-item-icon" aria-hidden="true">
        {item.kind === 'wish' && item.occasion ? (
          <OccasionIcon occasion={item.occasion} width={20} height={20} />
        ) : (
          <KindIcon kind={item.kind} width={20} height={20} />
        )}
      </span>
      <div className="book-item-body">
        <header className="book-item-head">
          <h3 className="book-item-title">{item.title}</h3>
          <time className="faint mono" dateTime={item.at}>
            {dayText(item.at)}
          </time>
        </header>
        {item.kind === 'photo' &&
          (item.imageUrl && !broken ? (
            <img
              className="book-thumb"
              src={item.imageUrl}
              alt={item.title}
              width={120}
              height={90}
              loading="lazy"
              decoding="async"
              onError={() => setBroken(true)}
            />
          ) : (
            <span className="book-thumb placeholder" aria-hidden="true">
              <KindIcon kind="photo" width={28} height={28} />
            </span>
          ))}
        {item.kind === 'wish' && item.cardLine && (
          <p className="book-card-line" lang={htmlLang(item.language)}>
            {item.cardLine}
          </p>
        )}
        {item.text && (
          <p className={`book-item-text${item.kind === 'care' ? ' care' : ''}`} lang={htmlLang(item.language)}>
            {item.text}
          </p>
        )}
        {item.kind === 'call' && item.followUps.length > 0 && (
          <p className="faint book-follow">Next time: {item.followUps[0]}</p>
        )}
        {item.audioUrl && (
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => onPlay(item)} aria-pressed={playing}>
            {playing ? <StopIcon /> : <SpeakerIcon width={16} height={16} />} {playing ? 'Stop' : 'Play'}
          </button>
        )}
      </div>
    </article>
  )
}

function RecapPanel({
  month,
  who,
  busy,
  playing,
  loadingAudio,
  userLanguage,
  onRecap,
  onListen,
}: {
  month: BookMonth
  who: string | null
  busy: boolean
  playing: boolean
  loadingAudio: boolean
  userLanguage: string
  onRecap: (refresh: boolean) => void
  onListen: (recap: MonthRecap) => void
}) {
  const monthName = month.label.split(' ')[0]
  const title = `${monthName} with ${who ?? 'the family'}`
  const recap = month.recap
  if (!recap) {
    return (
      <div className="book-recap empty">
        <button type="button" className="btn btn-ghost" onClick={() => onRecap(false)} disabled={busy}>
          <SparkIcon width={16} height={16} /> {busy ? 'Writing your recap…' : `This month: ${title}`}
        </button>
      </div>
    )
  }
  return (
    <div className="book-recap" aria-live="polite">
      <span className="eyebrow">
        <MemoryIcon width={14} height={14} /> {title}
      </span>
      <p lang={htmlLang(recap.language || userLanguage)}>{recap.text}</p>
      <div className="btn-row">
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => onListen(recap)} disabled={loadingAudio} aria-pressed={playing}>
          {playing ? <StopIcon /> : <SpeakerIcon width={16} height={16} />}{' '}
          {loadingAudio ? 'Getting the voice ready…' : playing ? 'Stop' : 'Listen'}
        </button>
        {recap.stale && (
          <button type="button" className="btn btn-link" onClick={() => onRecap(true)} disabled={busy}>
            <RedoIcon /> {busy ? 'Updating…' : 'New moments since. Update it'}
          </button>
        )}
      </div>
    </div>
  )
}

/**
 * The family memory book: calls, voice notes, letters, photos, wishes and care follow-ups,
 * month by month, with a short recap of each month that Saath can read aloud.
 */
export function MemoryBook({ user, onBack, initialWith = null }: { user: User; onBack: () => void; initialWith?: Id | null }) {
  const [withId, setWithId] = useState<string | null>(initialWith === null ? null : String(initialWith))
  const [book, setBook] = useState<Book | null>(null)
  const [people, setPeople] = useState<Book['people']>([])
  const [error, setError] = useState<string | null>(null)
  const { playing, play, stop } = useTapAudio<string>(setError)
  const [recapBusy, setRecapBusy] = useState<string | null>(null)
  const [loadingAudio, setLoadingAudio] = useState<string | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [loadTry, setLoadTry] = useState(0)
  const [query, setQuery] = useState('')
  const [kind, setKind] = useState<BookKind | null>(null)
  const searching = query !== '' || kind !== null

  useEffect(() => {
    let alive = true
    setBook(null)
    setLoadError(null)
    memoryBookApi.book(user.id, { withId, q: query, kinds: kind ? [kind] : [] }).then(
      (b) => {
        if (!alive) return
        setBook(b)
        if (b.people.length) setPeople(b.people)
      },
      (err) => {
        if (alive) setLoadError(describeError(err))
      },
    )
    return () => {
      alive = false
    }
  }, [user.id, withId, query, kind, loadTry])

  // A new filter shows other months, so whatever was playing stops; so does leaving the screen.
  useEffect(() => stop, [stop, withId, query, kind])

  const who = withId ? (people.find((p) => String(p.user.id) === withId)?.displayName ?? null) : null

  const toggle = (key: string, src: string | (() => Promise<string | null>)) => {
    if (playing === key) stop()
    else void play(key, src)
  }

  const setRecap = (month: string, recap: MonthRecap) =>
    setBook((b) => b && { ...b, months: b.months.map((m) => (m.month === month ? { ...m, recap } : m)) })

  const writeRecap = async (month: BookMonth, refresh: boolean) => {
    setError(null)
    setRecapBusy(month.month)
    try {
      setRecap(month.month, await memoryBookApi.recap(user.id, month.month, withId, refresh))
    } catch (err) {
      setError(describeError(err))
    } finally {
      setRecapBusy(null)
    }
  }

  const listen = (month: BookMonth, recap: MonthRecap) =>
    toggle(`recap-${month.month}`, audioUrl(recap.audioUrl) || (() => fetchVoice(month, recap)))

  const fetchVoice = async (month: BookMonth, recap: MonthRecap) => {
    setLoadingAudio(month.month)
    try {
      const r = await memoryBookApi.listen(user.id, month.month, withId)
      setRecap(month.month, { ...recap, audioUrl: r.audioUrl })
      return audioUrl(r.audioUrl) || null
    } catch (err) {
      setError(describeError(err))
      return null
    } finally {
      setLoadingAudio(null)
    }
  }

  return (
    <div className="book-screen">
      <button type="button" className="btn-link back" onClick={onBack}>
        <BackIcon /> Back
      </button>
      <header className="page-head care-head">
        <div className="care-head-copy">
          <h1 className="display">
            Memory <em>book</em>
          </h1>
          <p className="muted">
            Every call, voice note, letter, photo and wish you've shared, month by month. Ask for a month's recap and Saath
            reads it to you in your language.
          </p>
        </div>
        <Keepsake3D what="book" />
      </header>

      {error && <Notice onClose={() => setError(null)}>{error}</Notice>}

      {people.length > 0 && (
        <div className="book-filter" role="group" aria-label="Show memories with">
          <button type="button" className={`chip-btn${withId === null ? ' active' : ''}`} aria-pressed={withId === null} onClick={() => setWithId(null)}>
            Everyone
          </button>
          {people.map((p) => (
            <button
              key={String(p.user.id)}
              type="button"
              className={`chip-btn${withId === String(p.user.id) ? ' active' : ''}`}
              aria-pressed={withId === String(p.user.id)}
              onClick={() => setWithId(String(p.user.id))}
            >
              <Avatar name={p.displayName} them /> {p.displayName} <span className="faint mono">{p.count}</span>
            </button>
          ))}
        </div>
      )}

      {people.length > 0 && (
        <BookSearch kind={kind} found={book?.total ?? null} searching={searching} onQuery={setQuery} onKind={setKind} />
      )}

      {!book && loadError ? (
        <Notice onRetry={() => setLoadTry((n) => n + 1)}>Your memory book didn't open. {loadError}</Notice>
      ) : !book ? (
        <SkeletonGroup label="Opening your memory book…" className="book-loading">
          {[0, 1].map((i) => <div className="book-month" key={i}><div className="book-month-head"><Bone w="38%" h="1.6em" /><Bone w="24%" h="0.9em" /></div><div className="book-recap"><Bone w="52%" h="1em" /><Bone w="86%" h="1em" /><Bone w="68%" h="1em" /></div><ol className="book-timeline">{[0, 1, 2].map((j) => <li key={j}><div className="book-item"><Bone w="36px" h="36px" round /><div className="book-item-body"><Bone w="56%" h="1em" /><Bone w="88%" h="1em" /><Bone w="64%" h="1em" /></div></div></li>)}</ol></div>)}
        </SkeletonGroup>
      ) : searching && book.months.length === 0 ? null : book.months.length === 0 ? (
        <EmptyState
          art="calls"
          aside={
            <div className="book-first-steps">
              <span className="page-example-label">What you’ll find here</span>
              <ul>
                <li>Calls and the memories saved from them</li>
                <li>Voice notes, letters and wishes</li>
                <li>A monthly recap you can listen to</li>
              </ul>
            </div>
          }
        >
          <p>Nothing here yet. Calls, notes, letters and wishes you share show up here, month by month.</p>
        </EmptyState>
      ) : (
        book.months.map((m) => (
          <section key={m.month} className="book-month" aria-labelledby={`month-${m.month}`}>
            <header className="book-month-head">
              <h2 className="h2" id={`month-${m.month}`}>
                {m.label}
              </h2>
              <span className="faint mono">{countsText(m.counts)}</span>
            </header>
            {!searching && <RecapPanel
              month={m}
              who={who}
              busy={recapBusy === m.month}
              playing={playing === `recap-${m.month}`}
              loadingAudio={loadingAudio === m.month}
              userLanguage={user.language}
              onRecap={(refresh) => void writeRecap(m, refresh)}
              onListen={(r) => void listen(m, r)}
            />}
            <ol className="book-timeline">
              {m.items.map((item) => (
                <li key={item.id}>
                  <BookCard
                    item={item}
                    playing={playing === item.id}
                    onPlay={(it) => {
                      const src = audioUrl(it.audioUrl)
                      if (src) toggle(it.id, src)
                    }}
                  />
                </li>
              ))}
            </ol>
          </section>
        ))
      )}
    </div>
  )
}
