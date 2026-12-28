import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { audioUrl, describeError, type Id, type User } from '../lib/api'
import { agoText, daysSinceIso, familyApi, type FamilyMember } from '../lib/familyApi'
import {
  DEFAULT_OCCASIONS,
  STYLE_LABELS,
  upcomingText,
  validDateValue,
  whenText,
  wishesApi,
  type FamilyDates,
  type Occasion,
  type Upcoming,
  type Wish,
  type WishBox,
  type WishStyle,
} from '../lib/wishesApi'
import { htmlLang, nativeName } from '../lib/languages'
import { Keepsake3D } from '../components/Keepsake3D'
import { AiVoice } from '../components/AiVoice'
import { Avatar } from '../components/Avatar'
import { EmptyState } from '../components/EmptyState'
import { Notice } from '../components/Notice'
import { Bone, SkeletonGroup } from '../components/Skeleton'
import { BackIcon, CheckIcon, RedoIcon, SpeakerIcon, SparkIcon, StopIcon, TranslateIcon } from '../components/Icons'
import { OccasionIcon } from '../components/OccasionIcon'
import { onTabListKey } from '../hooks/tabKeys'
import { useTapAudio } from '../hooks/useTapAudio'
import '../wishes.css'
import { track } from '../lib/analytics'

export interface WishPreset {
  userId?: Id
  occasion?: string
}

type Tab = 'send' | 'inbox' | 'sent' | 'dates'
type Phase = 'compose' | 'writing' | 'preview' | 'editing' | 'sending' | 'sent'

const NOTE_MAX = 200
const TEXT_MAX = 700

/** The festive card: the greeting and the wish in the reader's language. */
export function WishCard({
  wish,
  mine,
  playing = false,
  loadingAudio = false,
  onListen,
}: {
  wish: Wish
  mine: boolean
  playing?: boolean
  loadingAudio?: boolean
  onListen?: () => void
}) {
  const other = mine ? wish.recipient : wish.sender
  const translated = wish.text.trim() !== wish.translation.trim()
  // The sender reads their own words first; the recipient reads what arrived.
  const headline = mine ? wish.cardLine : wish.cardLineTranslation
  const body = mine ? wish.text : wish.translation
  const bodyLang = mine ? wish.sourceLanguage : wish.targetLanguage
  return (
    <article
      className={`wish-card occasion-${wish.occasion}${wish.unread ? ' unread' : ''}`}
      aria-label={`${wish.occasionLabel} wish ${mine ? 'to' : 'from'} ${other?.name ?? 'family'}`}
      data-tilt-card
    >
      <div className="wish-card-glow" aria-hidden="true" />
      <header className="wish-card-head">
        <span className="wish-card-icon">
          <OccasionIcon occasion={wish.occasion} width={26} height={26} />
        </span>
        <span className="wish-card-meta">
          <span className="eyebrow">{wish.occasionLabel}</span>
          <span className="faint mono">
            {mine ? `To ${other?.name ?? 'family'}` : `From ${other?.name ?? 'family'}`}
            {wish.sentAt && ` · ${agoText(daysSinceIso(wish.sentAt))}`}
          </span>
        </span>
        {wish.unread && <span className="unread-dot" role="img" aria-label="New" />}
      </header>
      <h3 className="wish-card-line" lang={htmlLang(mine ? wish.sourceLanguage : wish.targetLanguage)}>
        {headline}
      </h3>
      <p className="wish-card-text" lang={htmlLang(bodyLang)}>
        {body}
      </p>
      {translated && (
        <details className="wish-card-other">
          <summary>
            <TranslateIcon width={14} height={14} />{' '}
            {mine ? `What ${other?.name ?? 'they'} will hear` : 'In their words'} (
            {nativeName(mine ? wish.targetLanguage : wish.sourceLanguage)})
          </summary>
          <p lang={htmlLang(mine ? wish.targetLanguage : wish.sourceLanguage)}>{mine ? wish.translation : wish.text}</p>
        </details>
      )}
      {onListen && (
        <div className="btn-row">
          <button type="button" className="btn btn-ghost btn-sm" onClick={onListen} disabled={loadingAudio} aria-pressed={playing}>
            {playing ? <StopIcon /> : <SpeakerIcon width={16} height={16} />}{' '}
            {loadingAudio ? 'Getting the voice ready…' : playing ? 'Stop' : mine ? 'Hear what they hear' : 'Play'}
          </button>
          {wish.voice && (
            <span className="faint mono wish-voice">
              {wish.voice === 'cloned' ? (mine ? 'in your voice · ' : 'in their voice · ') : 'standard voice'}
              <AiVoice voice={wish.voice} />
            </span>
          )}
        </div>
      )}
    </article>
  )
}

function DatesRow({
  row,
  onSave,
}: {
  row: FamilyDates
  onSave: (birthday: string, anniversary: string) => Promise<void>
}) {
  const [birthday, setBirthday] = useState(row.birthday?.value ?? '')
  const [anniversary, setAnniversary] = useState(row.anniversary?.value ?? '')
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)
  const bad = (v: string) => v.trim() !== '' && !validDateValue(v)
  const changed = birthday !== (row.birthday?.value ?? '') || anniversary !== (row.anniversary?.value ?? '')
  const id = String(row.user.id)

  const savedTimer = useRef<number | undefined>(undefined)
  useEffect(() => () => window.clearTimeout(savedTimer.current), [])

  const save = async (e: FormEvent) => {
    e.preventDefault()
    if (saving || bad(birthday) || bad(anniversary)) return
    setSaving(true)
    try {
      await onSave(birthday, anniversary)
      setSaved(true)
      window.clearTimeout(savedTimer.current)
      savedTimer.current = window.setTimeout(() => setSaved(false), 1800)
    } catch {
      /* the screen shows the error */
    } finally {
      setSaving(false)
    }
  }

  return (
    <form className="dates-row" onSubmit={save} aria-label={`Dates for ${row.displayName}`}>
      <span className="dates-who">
        <Avatar name={row.displayName} them />
        <strong>{row.displayName}</strong>
      </span>
      <label className="dates-field">
        <span className="faint">Birthday</span>
        <input
          className="input"
          id={`bday-${id}`}
          value={birthday}
          onChange={(e) => setBirthday(e.target.value)}
          placeholder="1948-01-05 or 01-05"
          inputMode="numeric"
          aria-invalid={bad(birthday) || undefined}
        />
      </label>
      <label className="dates-field">
        <span className="faint">Anniversary</span>
        <input
          className="input"
          id={`anniv-${id}`}
          value={anniversary}
          onChange={(e) => setAnniversary(e.target.value)}
          placeholder="optional"
          inputMode="numeric"
          aria-invalid={bad(anniversary) || undefined}
        />
      </label>
      <button className="btn btn-ghost btn-sm" disabled={!changed || saving || bad(birthday) || bad(anniversary)}>
        {saved ? <CheckIcon /> : null} {saving ? 'Saving…' : saved ? 'Saved' : 'Save'}
      </button>
      {(bad(birthday) || bad(anniversary)) && (
        <p className="dates-hint" role="alert">
          Use year-month-day (1948-01-05) or just month-day (01-05).
        </p>
      )}
    </form>
  )
}

/**
 * Voice wishes: pick someone and an occasion, Sarvam 105B writes a warm wish from your
 * recent calls, Mayura puts it in their language, and it arrives in your own voice.
 */
export function Wishes({ user, onBack, preset, onAddFamily }: { user: User; onBack: () => void; preset?: WishPreset; onAddFamily?: () => void }) {
  const [tab, setTab] = useState<Tab>('send')
  const [error, setError] = useState<string | null>(null)
  const { playing, play, stop: stopAudio } = useTapAudio<number>(setError)
  const [family, setFamily] = useState<FamilyMember[] | null>(null)
  const [occasions, setOccasions] = useState<Occasion[]>(DEFAULT_OCCASIONS)
  const [upcoming, setUpcoming] = useState<Upcoming[]>([])
  const [box, setBox] = useState<WishBox | null>(null)
  const [dates, setDates] = useState<FamilyDates[] | null>(null)

  // Composing
  const [toId, setToId] = useState<string | null>(preset?.userId !== undefined ? String(preset.userId) : null)
  const [occasion, setOccasion] = useState<string | null>(preset?.occasion ?? null)
  const [note, setNote] = useState('')
  const [style, setStyle] = useState<WishStyle>('classic-colloquial')
  const [phase, setPhase] = useState<Phase>('compose')
  const [draft, setDraft] = useState<Wish | null>(null)
  const [editText, setEditText] = useState('')
  const [editTranslation, setEditTranslation] = useState('')

  // Audio
  const [loadingAudio, setLoadingAudio] = useState<number | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [loadTry, setLoadTry] = useState(0)
  const [familyError, setFamilyError] = useState(false)

  useEffect(() => {
    let alive = true
    setLoadError(null)
    setFamilyError(false)
    familyApi.family(user.id).then(
      (f) => alive && setFamily(f),
      () => {
        if (!alive) return
        setFamily(null)
        setFamilyError(true)
      },
    )
    wishesApi.occasions().then(
      (o) => alive && setOccasions(o),
      () => undefined,
    )
    wishesApi.upcoming(user.id).then(
      (u) => alive && setUpcoming(u),
      () => undefined,
    )
    wishesApi.list(user.id).then(
      (b) => alive && setBox(b),
      (err) => {
        if (alive) setLoadError(describeError(err))
      },
    )
    return () => {
      alive = false
    }
  }, [user.id, loadTry])

  useEffect(() => {
    if (tab !== 'dates' || dates !== null) return
    let alive = true
    wishesApi.familyDates(user.id).then(
      (d) => alive && setDates(d),
      (err) => {
        if (!alive) return
        setDates([])
        setError(describeError(err))
      },
    )
    return () => {
      alive = false
    }
  }, [tab, dates, user.id])

  const to = useMemo(() => family?.find((f) => String(f.user.id) === toId) ?? null, [family, toId])
  const soonFor = useMemo(() => {
    const m = new Map<string, Upcoming>()
    for (const u of upcoming) if (to && String(u.user.id) === String(to.user.id) && !m.has(u.occasion)) m.set(u.occasion, u)
    return m
  }, [upcoming, to])

  const patchWish = useCallback((w: Wish) => {
    const swap = (list: Wish[]) => list.map((x) => (x.id === w.id ? w : x))
    setBox((b) => b && { ...b, inbox: swap(b.inbox), sent: swap(b.sent), drafts: swap(b.drafts) })
    setDraft((d) => (d && d.id === w.id ? w : d))
  }, [])

  const listen = async (w: Wish) => {
    if (playing === w.id) return stopAudio()
    let failed = false
    await play(w.id, audioUrl(w.audioUrl) || (async () => {
      const src = await fetchVoice(w)
      failed = !src
      return src
    }))
    if (!failed && w.unread && w.status === 'sent' && String(w.recipientId) === String(user.id)) void markRead(w)
  }

  const fetchVoice = async (w: Wish) => {
    setLoadingAudio(w.id)
    try {
      const r = await wishesApi.speak(w.id, user.id)
      patchWish({ ...w, audioUrl: r.audioUrl, voice: r.voice })
      return audioUrl(r.audioUrl) || null
    } catch (err) {
      setError(describeError(err))
      return null
    } finally {
      setLoadingAudio(null)
    }
  }

  const markRead = async (w: Wish) => {
    setBox((b) => b && { ...b, unread: Math.max(0, b.unread - 1), inbox: b.inbox.map((x) => (x.id === w.id ? { ...x, unread: false } : x)) })
    try {
      await wishesApi.markRead(w.id, user.id)
    } catch {
      /* the dot comes back next time */
    }
  }

  const write = async (e?: FormEvent) => {
    e?.preventDefault()
    if (!to || !occasion) return
    setError(null)
    setPhase('writing')
    try {
      const w = await wishesApi.draft({ senderId: user.id, recipientId: to.user.id, occasion, note, style })
      setDraft(w)
      setBox((b) => b && { ...b, drafts: [w, ...b.drafts] })
      setPhase('preview')
    } catch (err) {
      setError(describeError(err))
      setPhase('compose')
    }
  }

  const continueDraft = (w: Wish) => {
    setDraft(w)
    setToId(String(w.recipientId))
    setOccasion(w.occasion)
    setStyle(w.style)
    setNote(w.personalNote)
    setPhase('preview')
  }

  const startEdit = () => {
    if (!draft) return
    setEditText(draft.text)
    setEditTranslation(draft.translation)
    setPhase('editing')
  }

  const saveEdit = async (e: FormEvent) => {
    e.preventDefault()
    if (!draft) return
    const text = editText.trim()
    const translation = editTranslation.trim()
    if (!text) return
    setError(null)
    setPhase('writing')
    try {
      const textChanged = text !== draft.text
      const trChanged = translation !== draft.translation && translation !== ''
      // A changed wish is translated again, unless their words were edited by hand too.
      const w = await wishesApi.edit(draft.id, user.id, {
        ...(textChanged ? { text } : {}),
        ...(trChanged ? { translation } : {}),
      })
      stopAudio()
      patchWish(w)
      setDraft(w)
      setPhase('preview')
    } catch (err) {
      setError(describeError(err))
      setPhase('editing')
    }
  }

  const changeStyle = async (s: WishStyle) => {
    setStyle(s)
    if (!draft || draft.style === s || phase !== 'preview') return
    setPhase('writing')
    try {
      const w = await wishesApi.edit(draft.id, user.id, { style: s })
      stopAudio()
      patchWish(w)
      setDraft(w)
    } catch (err) {
      setError(describeError(err))
    } finally {
      setPhase('preview')
    }
  }

  const rewrite = async () => {
    if (!draft) return
    setError(null)
    setPhase('writing')
    try {
      const w = await wishesApi.regenerate(draft.id, user.id, note)
      stopAudio()
      patchWish(w)
      setDraft(w)
    } catch (err) {
      setError(describeError(err))
    } finally {
      setPhase('preview')
    }
  }

  const discard = async () => {
    if (!draft || busy) return
    stopAudio()
    try {
      await wishesApi.remove(draft.id, user.id)
    } catch {
      /* a stray draft does no harm */
    }
    setBox((b) => b && { ...b, drafts: b.drafts.filter((d) => d.id !== draft.id) })
    setDraft(null)
    setPhase('compose')
  }

  const send = async () => {
    if (!draft) return
    setError(null)
    setPhase('sending')
    try {
      const w = await wishesApi.send(draft.id, user.id)
      setDraft(w)
      setBox((b) => b && { ...b, drafts: b.drafts.filter((d) => d.id !== w.id), sent: [w, ...b.sent] })
      setUpcoming((list) =>
        list.map((u) => (String(u.user.id) === String(w.recipientId) && u.occasion === w.occasion ? { ...u, wished: true } : u)),
      )
      setPhase('sent')
      track('wish_sent')
    } catch (err) {
      setError(describeError(err))
      setPhase('preview')
    }
  }

  const another = () => {
    stopAudio()
    setDraft(null)
    setNote('')
    setOccasion(null)
    setPhase('compose')
  }

  const saveDates = async (row: FamilyDates, birthday: string, anniversary: string) => {
    try {
      const saved = await wishesApi.setDates(user.id, row.user.id, { birthday, anniversary })
      setDates((list) => list && list.map((d) => (d.user.id === row.user.id ? { ...d, ...saved } : d)))
      wishesApi.upcoming(user.id).then(setUpcoming, () => undefined)
    } catch (err) {
      setError(describeError(err))
      throw err
    }
  }

  const fromUpcoming = (u: Upcoming) => {
    setTab('send')
    setDraft(null)
    setToId(String(u.user.id))
    setOccasion(u.occasion)
    setPhase('compose')
  }

  const busy = phase === 'writing' || phase === 'sending'
  const list = box ? (tab === 'inbox' ? box.inbox : tab === 'sent' ? box.sent : null) : null
  const toName = to?.displayName ?? draft?.recipient?.name ?? 'them'

  return (
    <div className="wishes-screen">
      <button type="button" className="btn-link back" onClick={onBack}>
        <BackIcon /> Back
      </button>
      <header className="page-head care-head">
        <div className="care-head-copy">
          <h1 className="display">
            Send a <em>wish</em>
          </h1>
          <p className="muted">
            New Year, Pongal, a birthday, or just because. Saath writes a warm wish from your recent calls and puts it in their
            language. They hear it {user.voice_id ? 'in your own voice' : 'in a clear standard voice'}.
          </p>
        </div>
        <Keepsake3D what="diya" />
      </header>

      {error && <Notice onClose={() => setError(null)}>{error}</Notice>}

      <div className="notes-tabs" role="tablist" aria-label="Wishes" onKeyDown={onTabListKey}>
        {(['send', 'inbox', 'sent', 'dates'] as Tab[]).map((t) => (
          <button
            key={t}
            type="button"
            role="tab"
            id={`wishes-tab-${t}`}
            aria-controls="wishes-panel"
            tabIndex={tab === t ? 0 : -1}
            aria-selected={tab === t}
            className={`notes-tab${tab === t ? ' active' : ''}`}
            onClick={() => setTab(t)}
          >
            {t === 'send'
              ? 'Send a wish'
              : t === 'inbox'
                ? `Received${box?.unread ? ` (${box.unread})` : ''}`
                : t === 'sent'
                  ? 'Sent'
                  : 'Birthdays'}
          </button>
        ))}
      </div>

      <div className="tab-panel" role="tabpanel" id="wishes-panel" aria-labelledby={`wishes-tab-${tab}`}>
      {tab === 'send' && (
        <section className="card wish-compose" aria-live="polite" aria-busy={busy}>
          {(phase === 'compose' || (phase === 'writing' && !draft)) && (
            <form onSubmit={write} className="wish-form">
              <div className="wish-what">
                {upcoming.some((u) => !u.wished) && (
                  <div className="wish-soon" role="group" aria-label="Coming up">
                    <span className="eyebrow">Coming up</span>
                    <div className="chips">
                      {upcoming
                        .filter((u) => !u.wished)
                        .slice(0, 4)
                        .map((u) => (
                          <button
                            key={`${u.occasion}-${u.user.id}`}
                            type="button"
                            className="chip-btn wish-soon-chip"
                            onClick={() => fromUpcoming(u)}
                          >
                            <OccasionIcon occasion={u.occasion} width={16} height={16} /> {upcomingText(u)}
                            {u.kind === 'festival' && ` · ${u.displayName}`}
                          </button>
                        ))}
                    </div>
                  </div>
                )}

                {box && box.drafts.length > 0 && (
                  <div className="wish-drafts">
                    <span className="eyebrow">Not sent yet</span>
                    <ul>
                      {box.drafts.slice(0, 3).map((d) => (
                        <li key={d.id}>
                          <span>
                            {d.occasionLabel} wish to {d.recipient?.name ?? 'family'}
                          </span>
                          <button type="button" className="btn-link" onClick={() => continueDraft(d)}>
                            Continue
                          </button>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                <fieldset className="wish-step">
                  <legend className="h2">Who is it for?</legend>
                  {family === null && familyError ? (
                    <Notice onRetry={() => setLoadTry((n) => n + 1)}>Your family list didn't load.</Notice>
                  ) : family === null ? (
                    <SkeletonGroup label="Loading family…" className="wish-people">
                      {[0, 1].map((i) => <div className="chip-btn letter-to-chip skeleton-person" key={i}><Bone w="36px" h="36px" round /><Bone w="5em" h="0.9em" /><Bone w="3em" h="0.75em" /></div>)}
                    </SkeletonGroup>
                  ) : family.length === 0 ? (
                    <div className="stack">
                      <p className="faint">Add someone first. Send them your link, and once you connect you can wish them.</p>
                      {onAddFamily && <button type="button" className="btn btn-primary" onClick={onAddFamily}>Invite family</button>}
                    </div>
                  ) : (
                    <div className="letter-to">
                      {family.map((f) => (
                        <button
                          key={String(f.user.id)}
                          type="button"
                          className={`chip-btn letter-to-chip${toId === String(f.user.id) ? ' active' : ''}`}
                          aria-pressed={toId === String(f.user.id)}
                          onClick={() => setToId(String(f.user.id))}
                        >
                          <Avatar name={f.displayName} them />
                          <span>{f.displayName}</span>
                          <span className="faint" lang={htmlLang(f.user.language)}>
                            {nativeName(f.user.language)}
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                </fieldset>

                <fieldset className="wish-step">
                  <legend className="h2">What's the occasion?</legend>
                  <div className="occasion-grid">
                    {occasions.map((o) => {
                      const soon = soonFor.get(String(o.id))
                      return (
                        <button
                          key={o.id}
                          type="button"
                          className={`occasion-card occasion-${o.id}${occasion === o.id ? ' active' : ''}`}
                          aria-pressed={occasion === o.id}
                          onClick={() => setOccasion(String(o.id))}
                        >
                          <OccasionIcon occasion={String(o.id)} width={26} height={26} />
                          <span className="occasion-name">{o.label}</span>
                          {soon && <span className="occasion-soon mono">{whenText(soon.daysUntil)}</span>}
                        </button>
                      )
                    })}
                  </div>
                </fieldset>
              </div>

              <div className="wish-how">
                <div className="wish-step">
                  <label className="h2" htmlFor="wish-note">
                    Anything to add? <span className="faint">(optional)</span>
                  </label>
                  <input
                    id="wish-note"
                    className="input"
                    value={note}
                    maxLength={NOTE_MAX}
                    onChange={(e) => setNote(e.target.value)}
                    placeholder={to ? `e.g. "Can't wait to see you, ${to.displayName}"` : 'A line you want in the wish'}
                  />
                </div>

                <fieldset className="wish-step">
                  <legend className="h2">Tone</legend>
                  <div className="tone-row">
                    {(Object.keys(STYLE_LABELS) as WishStyle[]).map((s) => (
                      <button
                        key={s}
                        type="button"
                        className={`tone-btn${style === s ? ' active' : ''}`}
                        aria-pressed={style === s}
                        onClick={() => setStyle(s)}
                      >
                        <strong>{STYLE_LABELS[s].label}</strong>
                        <span className="faint">{STYLE_LABELS[s].hint}</span>
                      </button>
                    ))}
                  </div>
                </fieldset>

                <button className="btn btn-primary btn-block" disabled={!to || !occasion || busy}>
                  <SparkIcon width={18} height={18} /> {phase === 'writing' ? 'Writing your wish…' : 'Write my wish'}
                </button>
              </div>
            </form>
          )}

          {draft && (phase === 'preview' || phase === 'writing' || phase === 'sending') && (
            <div className="wish-preview">
              <div className="wish-preview-head">
                <h2 className="h2">Your wish for {toName}</h2>
                {draft.memoriesUsed > 0 && !draft.fallback && (
                  <span className="chip">From your last {draft.memoriesUsed === 1 ? 'call' : `${draft.memoriesUsed} calls`}</span>
                )}
              </div>
              <WishCard wish={draft} mine playing={playing === draft.id} loadingAudio={loadingAudio === draft.id} onListen={() => void listen(draft)} />
              {draft.fallback && <p className="faint">Written from a template this time. Edit it to make it yours.</p>}
              <div className="tone-row compact" role="group" aria-label="Tone">
                {(Object.keys(STYLE_LABELS) as WishStyle[]).map((s) => (
                  <button
                    key={s}
                    type="button"
                    className={`tone-btn${draft.style === s ? ' active' : ''}`}
                    aria-pressed={draft.style === s}
                    disabled={busy}
                    onClick={() => void changeStyle(s)}
                  >
                    {STYLE_LABELS[s].label}
                  </button>
                ))}
              </div>
              <div className="btn-row">
                <button type="button" className="btn btn-ghost" onClick={startEdit} disabled={busy}>
                  Edit
                </button>
                <button type="button" className="btn btn-ghost" onClick={() => void rewrite()} disabled={busy}>
                  <RedoIcon /> Write it again
                </button>
                <button type="button" className="btn btn-link" onClick={() => void discard()} disabled={busy}>
                  Discard
                </button>
                <span className="spacer" />
                <button type="button" className="btn btn-primary" onClick={() => void send()} disabled={busy}>
                  {phase === 'sending' ? 'Sending…' : phase === 'writing' ? 'Updating…' : `Send to ${toName}`}
                </button>
              </div>
            </div>
          )}

          {draft && phase === 'editing' && (
            <form
              className="wish-edit"
              onSubmit={saveEdit}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.preventDefault()
                  setPhase('preview')
                }
              }}
            >
              <label className="h2" htmlFor="wish-text">
                Your words <span className="faint">({nativeName(draft.sourceLanguage)})</span>
              </label>
              <textarea
                id="wish-text"
                className="input wish-textarea"
                value={editText}
                maxLength={TEXT_MAX}
                rows={4}
                lang={htmlLang(draft.sourceLanguage)}
                onChange={(e) => setEditText(e.target.value)}
              />
              {draft.sourceLanguage !== draft.targetLanguage && (
                <details className="wish-edit-theirs">
                  <summary>Fix their words by hand ({nativeName(draft.targetLanguage)})</summary>
                  <textarea
                    id="wish-translation"
                    aria-label={`What ${toName} will read`}
                    className="input wish-textarea"
                    value={editTranslation}
                    rows={4}
                    lang={htmlLang(draft.targetLanguage)}
                    onChange={(e) => setEditTranslation(e.target.value)}
                  />
                  <p className="faint">If you change your words above, Saath translates them again instead.</p>
                </details>
              )}
              <div className="btn-row">
                <button type="button" className="btn btn-ghost" onClick={() => setPhase('preview')}>
                  Cancel
                </button>
                <button className="btn btn-primary" disabled={!editText.trim()}>
                  Save
                </button>
              </div>
            </form>
          )}

          {draft && phase === 'sent' && (
            <div className="wish-sent" role="status">
              <span className="wish-sent-mark" aria-hidden="true">
                <CheckIcon width={28} height={28} />
              </span>
              <h2 className="h2">Sent to {toName}</h2>
              <p className="muted">
                It's in {toName}'s voice notes, in {nativeName(draft.targetLanguage)},{' '}
                {draft.voice === 'cloned' ? 'in your own voice' : 'in a clear standard voice'}.
              </p>
              {draft.voice === 'cloned' && (
                <p className="faint">
                  <AiVoice voice={draft.voice} full />
                </p>
              )}
              <WishCard wish={draft} mine />
              <button type="button" className="btn btn-primary" onClick={another}>
                <SparkIcon width={18} height={18} /> Send another wish
              </button>
            </div>
          )}
        </section>
      )}

      {(tab === 'inbox' || tab === 'sent') &&
        (!list && loadError ? (
          <Notice onRetry={() => setLoadTry((n) => n + 1)}>Your wishes didn't load. {loadError}</Notice>
        ) : !list ? (
          <SkeletonGroup label="Loading wishes…" className="wish-list">
            {[0, 1].map((i) => <div className="wish-card" key={i}><Bone w="42%" h="1em" /><Bone w="82%" h="1em" /><Bone w="68%" h="1em" /></div>)}
          </SkeletonGroup>
        ) : list.length === 0 ? (
          <EmptyState
            art="notes"
            action={
              <button type="button" className="btn btn-primary" onClick={() => setTab('send')}>
                <SparkIcon width={18} height={18} /> Send a wish
              </button>
            }
          >
            <p>{tab === 'inbox' ? 'No wishes yet. When family sends one, it shows up here as a card.' : "You haven't sent a wish yet."}</p>
          </EmptyState>
        ) : (
          <>
          <h2 className="sr-only">{tab === 'inbox' ? 'Wishes you received' : 'Wishes you sent'}</h2>
          <ul className="wish-list">
            {list.map((w) => (
              <li key={w.id}>
                <WishCard
                  wish={w}
                  mine={tab === 'sent'}
                  playing={playing === w.id}
                  loadingAudio={loadingAudio === w.id}
                  onListen={() => void listen(w)}
                />
              </li>
            ))}
          </ul>
          </>
        ))}

      {tab === 'dates' && (
        <div className="wish-dates">
          {upcoming.length > 0 && (
            <section className="card" aria-labelledby="upcoming-title">
              <h2 className="h2" id="upcoming-title">Coming up</h2>
              <ul className="upcoming-list">
                {upcoming.map((u) => (
                  <li key={`${u.occasion}-${u.user.id}`}>
                    <OccasionIcon occasion={u.occasion} width={18} height={18} />
                    <span>
                      {upcomingText(u)}
                      {u.kind === 'festival' && <span className="faint"> · {u.displayName}</span>}
                    </span>
                    {u.wished ? (
                      <span className="faint wished">
                        <CheckIcon width={14} height={14} /> Wished
                      </span>
                    ) : (
                      <button type="button" className="btn-link" onClick={() => fromUpcoming(u)}>
                        Send a wish
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          )}
          <section className="card" aria-labelledby="dates-title">
            <h2 className="h2" id="dates-title">Birthdays and anniversaries</h2>
            <p className="muted">Saath reminds you on the Family page a few days before, with a wish ready to write.</p>
            {dates === null ? (
              <SkeletonGroup label="Loading dates…" className="dates-list">
                {[0, 1].map((i) => <div className="dates-row" key={i}><span className="dates-who"><Bone w="44px" h="44px" round /><Bone w="7em" h="1em" /></span><span className="dates-field"><Bone w="5em" h="0.8em" /><Bone h="48px" /></span><span className="dates-field"><Bone w="5em" h="0.8em" /><Bone h="48px" /></span><Bone w="5em" h="48px" /></div>)}
              </SkeletonGroup>
            ) : dates.length === 0 ? (
              <div className="stack">
                <p className="faint">Dates can be added for people in your family.</p>
                {family?.length === 0 && onAddFamily && <button type="button" className="btn btn-primary" onClick={onAddFamily}>Invite family</button>}
              </div>
            ) : (
              <div className="dates-list">
                {dates.map((d) => (
                  <DatesRow key={String(d.user.id)} row={d} onSave={(b, a) => saveDates(d, b, a)} />
                ))}
              </div>
            )}
          </section>
        </div>
      )}
      </div>
    </div>
  )
}
