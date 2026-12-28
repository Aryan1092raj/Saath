import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { ApiError, describeError, type User } from '../lib/api'
import { saveFile } from '../lib/elderApi'
import { familyApi, type FamilyMember } from '../lib/familyApi'
import {
  dayAt,
  dayKey,
  familyTimeApi,
  formatSlot,
  freeLabel,
  offsetOn,
  type Poll,
  type PollSummary,
} from '../lib/familyTimeApi'
import { Notice } from '../components/Notice'
import { CheckIcon, PhoneIcon, ShareIcon } from '../components/Icons'
import { Bone, SkeletonGroup } from '../components/Skeleton'
import { EmptyState, Tiles } from '../components/EmptyState'
import { GroupPicker } from '../components/GroupPicker'
import { TimeGrid } from '../components/TimeGrid'
import '../easy.css'
import '../family-time.css'
import { BackButton } from '../components/BackButton'

const MAX_DATES = 14
const HOURS = Array.from({ length: 25 }, (_, h) => h)

const hourLabel = (h: number) =>
  h === 24 ? 'Midnight' : new Date(2026, 0, 1, h).toLocaleTimeString(undefined, { hour: 'numeric' })

const dayLabel = (key: string) =>
  dayAt(key).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })

function daysFromToday(n: number): string {
  const d = new Date()
  return dayKey(new Date(d.getFullYear(), d.getMonth(), d.getDate() + n))
}

const toggled = <T,>(list: T[], x: T) => (list.includes(x) ? list.filter((y) => y !== x) : [...list, x])

/** "Find a time": everyone marks when they are free, and the page shows what suits the most people. */
export function FamilyTime({ user, onAddFamily }: { user: User; onBack: () => void; onAddFamily?: () => void }) {
  const [openId, setOpenId] = useState<number | null>(null)
  if (openId !== null) return <PollPage key={openId} id={openId} user={user} onBack={() => setOpenId(null)} />
  return <PollList user={user} onOpen={setOpenId} onAddFamily={onAddFamily} />
}

function PollList({ user, onOpen, onAddFamily }: { user: User; onOpen: (id: number) => void; onAddFamily?: () => void }) {
  const ids = useId()
  const [polls, setPolls] = useState<PollSummary[] | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [reload, setReload] = useState(0)

  useEffect(() => {
    let alive = true
    setLoadError(null)
    familyTimeApi.list().then(
      (p) => alive && setPolls(p),
      (err) => alive && setLoadError(describeError(err)),
    )
    return () => {
      alive = false
    }
  }, [reload])

  const answered = (p: PollSummary) => p.members.find((m) => m.id === Number(user.id))?.answered === true
  const nextStep = (p: PollSummary) => (p.chosen_slot || answered(p) ? 'See times' : 'Add my times')
  const status = (p: PollSummary) => {
    if (p.chosen_slot) return `Chosen: ${formatSlot(p.chosen_slot)}`
    if (!answered(p)) return 'Waiting for your times'
    return `${p.members.filter((m) => m.answered).length} of ${p.members.length} have answered`
  }

  return (
    <div className="plans-screen family-time">
      <header className="page-head">
        <h1 className="display">
          A time that <em>suits everyone</em>
        </h1>
        <p className="muted">Pick a few days and send. Everyone marks when they are free. Saath shows the best time.</p>
      </header>

      <div className="family-time-cols">
        <div className="family-time-side">
          <section className="card settings-card" aria-labelledby={`${ids}-list`}>
            <h2 className="card-title" id={`${ids}-list`}>
              Already asked
            </h2>
            {loadError && <Notice onRetry={() => setReload((n) => n + 1)}>Your polls didn't load. {loadError}</Notice>}
            {!polls && !loadError && <SkeletonGroup label="Loading your polls…" className="plan-list">
              {[0, 1].map((i) => <div className="plan-row family-time-row" key={i}><div className="plan-main"><Bone w="56%" h="1em" /><Bone w="42%" h="0.85em" /></div><Bone w="7em" h="44px" /></div>)}
            </SkeletonGroup>}
            {polls?.length === 0 && (
              <EmptyState art="calls" compact>
                <p className="muted">No polls yet. Your first one will show up here.</p>
              </EmptyState>
            )}
            {polls && polls.length > 0 && (
              <ul className="plan-list">
                {polls.map((p) => (
                  <li key={p.id} className="plan-row family-time-row">
                    <div className="plan-main">
                      <strong>{p.title}</strong>
                      <span className="faint">{status(p)}</span>
                    </div>
                    <button type="button" className="btn btn-ghost" aria-label={`${nextStep(p)}: ${p.title}`} onClick={() => onOpen(p.id)}>
                      {nextStep(p)}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
          {polls?.length === 0 && (
            <Tiles
              label="How it works"
              items={[
                { icon: <ShareIcon />, title: 'You pick some days', text: 'Everyone you ask sees the poll on this page.' },
                { icon: <CheckIcon />, title: 'Everyone marks free times', text: 'Each person sees their own time zone.' },
                { icon: <PhoneIcon />, title: 'You choose the best one', text: 'Saath ranks the times that suit the most people.' },
              ]}
            />
          )}
        </div>
        <NewPoll user={user} onMade={(p) => onOpen(p.id)} onAddFamily={onAddFamily} />
      </div>
    </div>
  )
}

function NewPoll({ user, onMade, onAddFamily }: { user: User; onMade: (poll: Poll) => void; onAddFamily?: () => void }) {
  const ids = useId()
  // null while it loads, so the form doesn't flash "call someone first".
  const [family, setFamily] = useState<FamilyMember[] | null>(null)
  const [familyError, setFamilyError] = useState<string | null>(null)
  const [reload, setReload] = useState(0)
  const [title, setTitle] = useState('')
  const [who, setWho] = useState<string[]>([])
  const [dates, setDates] = useState<string[]>([])
  const [later, setLater] = useState('')
  const [start, setStart] = useState(17)
  const [end, setEnd] = useState(22)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    setFamilyError(null)
    familyApi.family(user.id).then(
      (f) => {
        if (!alive) return
        setFamily(f)
        setWho(f.map((m) => String(m.user.id)))
      },
      (err) => alive && setFamilyError(describeError(err)),
    )
    return () => {
      alive = false
    }
  }, [user.id, reload])

  const soon = Array.from({ length: 7 }, (_, i) => daysFromToday(i))
  const choices = [...new Set([...soon, ...dates])].sort()
  const full = dates.length >= MAX_DATES
  const laterOk = later >= soon[0] && later <= daysFromToday(365) && !dates.includes(later) && !full
  const problem = !title.trim()
    ? 'Give it a name.'
    : who.length === 0
      ? 'Pick at least one person.'
      : dates.length === 0
        ? 'Pick at least one day.'
        : null

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (problem) return
    setSaving(true)
    setError(null)
    try {
      const picked = [...dates].sort()
      onMade(
        await familyTimeApi.create({
          title: title.trim(),
          dates: picked,
          start_hour: start,
          end_hour: end,
          tz_offset: offsetOn(picked[0], start),
          timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          member_ids: (family ?? []).filter((m) => who.includes(String(m.user.id))).map((m) => m.user.id),
        }),
      )
    } catch (err) {
      setError(describeError(err))
      setSaving(false)
    }
  }

  const toggles = (items: { key: string; label: string }[], picked: string[], set: (next: string[]) => void, blocked = false) => (
    <div className="plan-day-row">
      {items.map(({ key, label }) => (
        <button
          key={key}
          type="button"
          className={`plan-day${picked.includes(key) ? ' on' : ''}`}
          aria-pressed={picked.includes(key)}
          disabled={blocked && !picked.includes(key)}
          onClick={() => set(toggled(picked, key))}
        >
          {label}
        </button>
      ))}
    </div>
  )

  return (
    <section className="card settings-card" aria-labelledby={`${ids}-form`}>
      <h2 className="card-title" id={`${ids}-form`}>
        Ask for a new time
      </h2>
      {familyError ? (
        <Notice onRetry={() => setReload((n) => n + 1)}>Your family didn't load. {familyError}</Notice>
      ) : family === null ? (
        <SkeletonGroup label="Loading your family…" className="stack family-time-form">
          <div className="field"><Bone w="36%" h="0.9em" /><Bone h="48px" /></div>
          <div className="field"><Bone w="28%" h="0.9em" /><div className="plan-day-row"><Bone w="7em" h="44px" /><Bone w="7em" h="44px" /></div></div>
          <div className="field"><Bone w="50%" h="0.9em" /><div className="day-strip">{[0, 1, 2, 3, 4].map((i) => <Bone key={i} h="82px" />)}</div></div>
          <div className="field"><Bone w="24%" h="0.9em" /><Bone h="48px" /></div>
          <Bone w="9em" h="48px" />
        </SkeletonGroup>
      ) : family.length === 0 ? (
        <div className="stack">
          <p className="muted">Add someone first. Once you connect, you can find a time together.</p>
          {onAddFamily && <button type="button" className="btn btn-primary" onClick={onAddFamily}>Invite family</button>}
        </div>
      ) : (
        <form className="stack family-time-form" onSubmit={submit} noValidate>
          <div className="field">
            <label htmlFor={`${ids}-title`}>What is the call for?</label>
            <input
              id={`${ids}-title`}
              className="input"
              value={title}
              maxLength={80}
              placeholder="New Year call"
              onChange={(e) => setTitle(e.target.value)}
            />
          </div>
          <fieldset className="field plan-days">
            <legend>Who to ask</legend>
            <GroupPicker everyone={family.map((m) => String(m.user.id))} who={who} onWho={setWho}>
              {toggles(family.map((m) => ({ key: String(m.user.id), label: m.displayName })), who, setWho)}
            </GroupPicker>
          </fieldset>
          <fieldset className="field plan-days">
            <legend>Which days could work? Pick up to {MAX_DATES}.</legend>
            <div className="day-strip">
              {choices.map((key) => (
                <button
                  key={key}
                  type="button"
                  className={`plan-day${dates.includes(key) ? ' on' : ''}`}
                  aria-label={dayLabel(key)}
                  aria-pressed={dates.includes(key)}
                  disabled={full && !dates.includes(key)}
                  onClick={() => setDates(toggled(dates, key))}
                >
                  <small>{dayAt(key).toLocaleDateString(undefined, { weekday: 'short' })}</small>
                  <strong>{dayAt(key).getDate()}</strong>
                  <small>{dayAt(key).toLocaleDateString(undefined, { month: 'short' })}</small>
                </button>
              ))}
            </div>
            <div className="day-later">
              <label htmlFor={`${ids}-later`}>Another day</label>
              <input
                id={`${ids}-later`}
                className="input plan-time"
                type="date"
                min={soon[0]}
                max={daysFromToday(365)}
                value={later}
                onChange={(e) => setLater(e.target.value)}
              />
              {later && (
                <button
                  type="button"
                  className="btn btn-ghost"
                  disabled={!laterOk}
                  onClick={() => {
                    setDates([...dates, later])
                    setLater('')
                  }}
                >
                  Add day
                </button>
              )}
            </div>
          </fieldset>
          <div className="btn-row family-time-hours" role="group" aria-label="Between what times?">
            <div className="field">
              <label htmlFor={`${ids}-start`}>From</label>
              <select
                id={`${ids}-start`}
                className="input settings-select"
                value={start}
                onChange={(e) => {
                  const h = Number(e.target.value)
                  setStart(h)
                  if (end <= h) setEnd(h + 1)
                }}
              >
                {HOURS.slice(0, 24).map((h) => (
                  <option key={h} value={h}>
                    {hourLabel(h)}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor={`${ids}-end`}>To</label>
              <select id={`${ids}-end`} className="input settings-select" value={end} onChange={(e) => setEnd(Number(e.target.value))}>
                {HOURS.slice(start + 1).map((h) => (
                  <option key={h} value={h}>
                    {hourLabel(h)}
                  </option>
                ))}
              </select>
            </div>
          </div>
          {error && <Notice onClose={() => setError(null)}>{error}</Notice>}
          <div className="btn-row family-time-send">
            {problem && <p className="faint small">{problem}</p>}
            <button type="submit" className="btn btn-primary" disabled={saving || problem !== null}>
              {saving ? 'Saving…' : 'Ask everyone'}
            </button>
          </div>
        </form>
      )}
    </section>
  )
}

function PollPage({ id, user, onBack }: { id: number; user: User; onBack: () => void }) {
  const ids = useId()
  const [poll, setPoll] = useState<Poll | null>(null)
  const [mine, setMine] = useState<Set<string>>(new Set())
  const [picked, setPicked] = useState<string | null>(null)
  const [asking, setAsking] = useState<{ slot: string } | 'delete' | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [ok, setOk] = useState<string | null>(null)
  const [reload, setReload] = useState(0)
  const heading = useRef<HTMLHeadingElement>(null)
  const confirm = useRef<HTMLDivElement>(null)

  useEffect(() => {
    let alive = true
    setError(null)
    familyTimeApi.get(id).then(
      (p) => {
        if (!alive) return
        setPoll(p)
        setMine(new Set(p.my_slots))
        heading.current?.focus()
      },
      (err) => alive && setError(describeError(err)),
    )
    return () => {
      alive = false
    }
  }, [id, reload])

  useEffect(() => {
    if (asking) confirm.current?.focus()
  }, [asking])

  const run = async (work: () => Promise<void>) => {
    setBusy(true)
    setError(null)
    setOk(null)
    try {
      await work()
    } catch (err) {
      setError(describeError(err))
      // The time was chosen while this page was open: show it.
      if (err instanceof ApiError && err.status === 409) familyTimeApi.get(id).then(setPoll, () => undefined)
    } finally {
      setBusy(false)
    }
  }

  if (!poll)
    return (
      <div className="plans-screen family-time family-time-poll-detail">
        {error ? (
          <>
            <header className="page-head"><div className="page-head-title-row"><h1 className="display">Find a time</h1><BackButton label="All polls" onClick={onBack} /></div></header>
            <Notice onRetry={() => setReload((n) => n + 1)}>This poll didn't load. {error}</Notice>
          </>
        ) : (
        <>
          <header className="page-head"><div className="page-head-title-row"><h1 className="display"><Bone w="52%" h="2em" /></h1><BackButton label="All polls" onClick={onBack} /></div><p className="muted">Times are shown in your time zone.</p></header>
          <SkeletonGroup label="Loading the poll…" className="family-time-cols">
            <section className="card settings-card"><Bone w="40%" h="1.3em" />{[0, 1, 2].map((i) => <div className="plan-row family-time-row" key={i}><div className="plan-main"><Bone w="58%" h="1em" /><Bone w="40%" h="0.85em" /></div><Bone w="6em" h="44px" /></div>)}</section>
            <section className="card settings-card"><Bone w="44%" h="1.3em" /><Bone h="180px" /><Bone w="9em" h="44px" /></section>
          </SkeletonGroup>
        </>
        )}
      </div>
    )

  const total = poll.members.length
  const names = (who: number[]) => poll.members.filter((m) => who.includes(m.id)).map((m) => m.display_name).join(', ')
  const waiting = poll.members.filter((m) => !m.answered)
  const answered = !waiting.some((m) => m.id === Number(user.id))
  const dirty = mine.size !== poll.my_slots.length || poll.my_slots.some((s) => !mine.has(s))
  const chosen = poll.chosen_slot
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone.replaceAll('_', ' ').replace('Calcutta', 'Kolkata') // Chrome still uses the old name

  const save = () =>
    run(async () => {
      setPoll(await familyTimeApi.saveSlots(id, [...mine]))
      setOk('Saved. You can change your times until one is chosen.')
    })

  const choose = (slot: string) =>
    run(async () => {
      setPoll(await familyTimeApi.choose(id, slot))
      setPicked(slot)
      setAsking(null)
    })

  const remove = () =>
    run(async () => {
      await familyTimeApi.remove(id)
      onBack()
    })

  const calendar = () =>
    run(async () => {
      saveFile(await familyTimeApi.calendarFile(id), `saath-family-time-${id}.ics`)
      setOk('The calendar file is downloading. Open it to add the call to your calendar.')
    })

  return (
    <div className="plans-screen family-time family-time-poll-detail">
      <header className="page-head">
        <div className="page-head-title-row"><h1 className="display" ref={heading} tabIndex={-1}>{poll.title}</h1><BackButton label="All polls" onClick={onBack} /></div>
        <p className="muted">Times are shown in your time zone, {zone}.</p>
      </header>

      {error && <Notice onClose={() => setError(null)}>{error}</Notice>}
      {ok && (
        <Notice kind="ok" onClose={() => setOk(null)}>
          {ok}
        </Notice>
      )}

      {asking && (
        <div className="card settings-card" ref={confirm} tabIndex={-1} role="group" aria-labelledby={`${ids}-ask`}>
          <p id={`${ids}-ask`}>
            {asking === 'delete'
              ? 'Delete this poll and everyone’s answers?'
              : `Choose ${formatSlot(asking.slot)}? This closes the poll. Nobody can change their times after.`}
          </p>
          <div className="btn-row">
            <button
              type="button"
              className={`btn ${asking === 'delete' ? 'btn-danger' : 'btn-primary'}`}
              disabled={busy}
              onClick={() => void (asking === 'delete' ? remove() : choose(asking.slot))}
            >
              {asking === 'delete' ? 'Delete poll' : 'Choose this time'}
            </button>
            <button type="button" className="btn btn-ghost" onClick={() => setAsking(null)}>
              Cancel
            </button>
          </div>
        </div>
      )}

      <section className="card settings-card" aria-labelledby={`${ids}-best`}>
        <h2 className="card-title" id={`${ids}-best`}>
          {chosen ? 'The time is set' : 'Best times'}
        </h2>
        {chosen ? (
          <>
            <p className="family-time-chosen">{formatSlot(chosen)}</p>
            <p className="muted">{freeLabel(poll.free[chosen]?.length ?? 0, total)}</p>
            <div className="btn-row">
              <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void calendar()}>
                Add to calendar
              </button>
            </div>
          </>
        ) : poll.best.length === 0 ? (
          <p className="muted">Nobody has marked a time yet.</p>
        ) : (
          <ol className="plan-list">
            {poll.best.map((b) => (
              <li key={b.slot} className="plan-row family-time-row">
                <div className="plan-main">
                  <strong>{formatSlot(b.slot)}</strong>
                  <span className="faint">{freeLabel(b.count, b.total)}</span>
                </div>
                {poll.mine && (
                  <button
                    type="button"
                    className="btn btn-ghost"
                    aria-label={`Choose ${formatSlot(b.slot)}`}
                    onClick={() => setAsking({ slot: b.slot })}
                  >
                    Choose
                  </button>
                )}
              </li>
            ))}
          </ol>
        )}
        {waiting.length > 0 && (
          <p className="muted">
            {chosen ? 'Did not answer' : 'Not answered yet'}: {names(waiting.map((m) => m.id))}
          </p>
        )}
      </section>

      <div className="family-time-pair">
        {!chosen && (
          <section className="card settings-card" aria-labelledby={`${ids}-mine`}>
            <h2 className="card-title" id={`${ids}-mine`}>
              When are you free?
            </h2>
            <p className="muted family-time-how" id={`${ids}-how`}>
              Tap a time, or drag across many. On a phone, hold for a moment first. With a keyboard, use the arrow keys and Space.
              Hold Shift to copy a mark along.
            </p>
            <TimeGrid
              slots={poll.slots}
              label="Your free times"
              cell={(s) => ({ text: mine.has(s) ? '✓' : '', say: 'I am free', pressed: mine.has(s), className: mine.has(s) ? 'on' : '' })}
              onPick={(s) => setMine(new Set(toggled([...mine], s)))}
              paint={{ selected: mine, onChange: setMine }}
            />
            <div className="btn-row">
              <button type="button" className="btn btn-primary" disabled={busy || (answered && !dirty)} onClick={() => void save()}>
                {mine.size === 0 ? 'Save: I am not free' : 'Save my times'}
              </button>
              {dirty && <span className="faint small">Not saved yet</span>}
              {ok && !dirty && (
                <span className="faint small" role="status">
                  Saved
                </span>
              )}
            </div>
          </section>
        )}

        <section className="card settings-card" aria-labelledby={`${ids}-all`}>
          <h2 className="card-title" id={`${ids}-all`}>
            Everyone's times
          </h2>
          <p className="muted">Each number is how many of the {total} are free. Tap one to see who.</p>
          <div className="family-time-who">
            {picked ? (
              <p>
                <strong>{formatSlot(picked)}</strong>
                <br />
                {poll.free[picked] ? `${freeLabel(poll.free[picked].length, total)}: ${names(poll.free[picked])}` : 'Nobody is free'}
              </p>
            ) : (
              <p className="faint">No time picked.</p>
            )}
            {poll.mine && !chosen && picked && (
              <button type="button" className="btn btn-ghost" onClick={() => setAsking({ slot: picked })}>
                Choose this time
              </button>
            )}
          </div>
          <TimeGrid
            slots={poll.slots}
            label="Everyone's free times"
            cell={(s) => {
              const who = poll.free[s] ?? []
              const all = who.length === total
              return {
                text: String(who.length),
                say: who.length ? `${freeLabel(who.length, total)}: ${names(who)}` : 'Nobody is free',
                pressed: s === picked,
                className: `${all ? 'on' : who.length ? 'some' : ''}${s === picked ? ' picked' : ''}`,
                style: { ['--heat' as string]: `${Math.round((who.length / total) * 55)}%` },
              }
            }}
            onPick={setPicked}
          />
        </section>
      </div>

      {poll.mine && (
        <div className="btn-row">
          <button type="button" className="btn-link" onClick={() => setAsking('delete')}>
            Delete this poll
          </button>
        </div>
      )}
    </div>
  )
}
