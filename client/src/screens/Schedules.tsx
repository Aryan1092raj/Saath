import { useEffect, useId, useMemo, useState, type FormEvent } from 'react'
import { describeError, type Id, type User } from '../lib/api'
import { familyApi, tzMinutes, type FamilyMember } from '../lib/familyApi'
import {
  dayName,
  elderApi,
  formatDays,
  formatNext,
  saveFile,
  type Schedule,
  type ScheduleList,
  type Weekday,
} from '../lib/elderApi'
import { Notice } from '../components/Notice'
import { PlanCalendar } from '../components/PlanCalendar'
import { BackIcon } from '../components/Icons'
import { Bone, SkeletonGroup } from '../components/Skeleton'
import { EmptyState } from '../components/EmptyState'
import '../easy.css'

const ALL_DAYS: Weekday[] = [0, 1, 2, 3, 4, 5, 6]

interface Draft {
  withId: string
  days: Weekday[]
  time: string
  note: string
}

const NO_PLANS: Schedule[] = []
const EMPTY: Draft = { withId: '', days: [6], time: '19:00', note: '' }

/** Problems with a plan form, before anything is sent. Empty when it is fine. */
export function draftProblem(d: Draft, editing: boolean): string | null {
  if (!editing && !d.withId) return 'Pick who the call is with.'
  if (d.days.length === 0) return 'Pick at least one day.'
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(d.time)) return 'Pick a time.'
  if (d.note.trim().length > 120) return 'Keep the note under 120 letters.'
  return null
}

/** Plan weekly calls ("Sundays 7 pm with Nani"), add them to a calendar, change or remove them. */
export function Schedules({ user, initialWith, onBack }: { user: User; initialWith?: Id; onBack: () => void }) {
  const ids = useId()
  const [list, setList] = useState<ScheduleList | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  // null while it loads, so the form doesn't flash "call someone first".
  const [family, setFamily] = useState<FamilyMember[] | null>(null)
  const [draft, setDraft] = useState<Draft>({ ...EMPTY, withId: initialWith == null ? '' : String(initialWith) })
  const [editing, setEditing] = useState<Schedule | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [ok, setOk] = useState<string | null>(null)
  const [busyId, setBusyId] = useState<number | null>(null)
  const [reload, setReload] = useState(0)

  useEffect(() => {
    let alive = true
    setLoadError(null)
    elderApi.schedules(user.id).then(
      (s) => alive && setList(s),
      (err) => alive && setLoadError(describeError(err)),
    )
    familyApi.family(user.id).then(
      (f) => {
        if (!alive) return
        setFamily(f)
        setDraft((d) => (d.withId || f.length === 0 ? d : { ...d, withId: String(f[0].user.id) }))
      },
      () => alive && setFamily((f) => f ?? []),
    )
    return () => {
      alive = false
    }
  }, [user.id, reload])

  const everyCall = useMemo(() => (list ? [...list.schedules, ...list.shared] : NO_PLANS), [list])
  const problem = draftProblem(draft, editing !== null)

  const toggleDay = (d: Weekday) =>
    setDraft((x) => ({ ...x, days: x.days.includes(d) ? x.days.filter((y) => y !== d) : ([...x.days, d] as Weekday[]).sort((a, b) => a - b) }))

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (problem) {
      setError(problem)
      return
    }
    setSaving(true)
    setError(null)
    try {
      const body = { weekdays: draft.days, time: draft.time, tzOffset: tzMinutes(), note: draft.note.trim() || null }
      if (editing) await elderApi.updateSchedule(user.id, editing.id, body)
      else {
        const who = family?.find((m) => String(m.user.id) === draft.withId)?.user.id ?? draft.withId
        await elderApi.createSchedule(user.id, { ...body, withUserId: who })
      }
      setOk(editing ? 'Plan updated.' : 'Planned. Saath will remind you when it is time.')
      setEditing(null)
      setDraft((d) => ({ ...EMPTY, withId: d.withId }))
      setReload((n) => n + 1)
    } catch (err) {
      setError(describeError(err))
    } finally {
      setSaving(false)
    }
  }

  const edit = (s: Schedule) => {
    setEditing(s)
    setOk(null)
    setDraft({ withId: String(s.withUser.id), days: s.weekdays, time: s.time, note: s.note ?? '' })
  }

  const remove = async (s: Schedule) => {
    setBusyId(s.id)
    try {
      await elderApi.deleteSchedule(user.id, s.id)
      setList((l) => (l ? { ...l, schedules: l.schedules.filter((x) => x.id !== s.id) } : l))
      if (editing?.id === s.id) {
        setEditing(null)
        setDraft(EMPTY)
      }
    } catch (err) {
      setError(describeError(err))
    } finally {
      setBusyId(null)
    }
  }

  const calendar = async (s: Schedule) => {
    setBusyId(s.id)
    try {
      saveFile(await elderApi.calendarFile(user.id, s.id), `saath-call-${s.displayName.replace(/[^\w-]+/g, '-')}.ics`)
      setOk('The calendar file is downloading. Open it to add the weekly call to your calendar.')
    } catch (err) {
      setError(describeError(err))
    } finally {
      setBusyId(null)
    }
  }

  const row = (s: Schedule) => (
    <li key={s.id} className="plan-row">
      <div className="plan-main">
        <strong>{s.displayName}</strong>
        <span className="muted">
          {formatDays(s.weekdays)} · {s.time}
          {s.note ? ` · ${s.note}` : ''}
        </span>
        {s.nextAt && <span className="faint">Next: {formatNext(s.nextAt)}</span>}
        {s.missed && <span className="plan-missed">Missed last time</span>}
      </div>
      <div className="btn-row">
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => calendar(s)} disabled={busyId !== null}>
          Add to calendar
        </button>
        {s.mine && (
          <>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => edit(s)} disabled={busyId !== null}>
              Change
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-sm settings-danger-link"
              onClick={() => remove(s)}
              disabled={busyId !== null}
            >
              {busyId === s.id ? 'Removing…' : 'Remove'}
            </button>
          </>
        )}
      </div>
    </li>
  )

  return (
    <div className="plans-screen">
      <button type="button" className="btn-link back" onClick={onBack}>
        <BackIcon /> Back
      </button>
      <header className="page-head">
        <h1 className="display">
          A call they can <em>count on</em>
        </h1>
        <p className="muted">
          Pick a day and time. When it comes, Saath shows a reminder with things to talk about. One tap rings them.
        </p>
      </header>

      {error && <Notice onClose={() => setError(null)}>{error}</Notice>}
      {ok && (
        <Notice kind="ok" onClose={() => setOk(null)}>
          {ok}
        </Notice>
      )}

      <PlanCalendar user={user} schedules={everyCall} />

      <section className="card settings-card" aria-labelledby={`${ids}-form`}>
        <h2 className="card-title" id={`${ids}-form`}>
          {editing ? `Change the call with ${editing.displayName}` : 'Plan a weekly call'}
        </h2>
        {family === null && !editing ? (
          <SkeletonGroup label="Loading your family…" className="stack">
            <div className="field"><Bone w="22%" h="0.9em" /><Bone h="48px" /></div>
            <div className="field"><Bone w="18%" h="0.9em" /><Bone h="48px" /></div>
            <div className="field"><Bone w="20%" h="0.9em" /><Bone h="48px" /></div>
            <Bone w="9em" h="48px" />
          </SkeletonGroup>
        ) : family?.length === 0 && !editing ? (
          <p className="muted">Once you have called someone on Saath, you can plan regular calls with them here.</p>
        ) : (
          <form className="stack" onSubmit={submit} noValidate>
            {!editing && (
              <div className="field">
                <label htmlFor={`${ids}-who`}>With</label>
                <select
                  id={`${ids}-who`}
                  className="input settings-select"
                  value={draft.withId}
                  onChange={(e) => setDraft((d) => ({ ...d, withId: e.target.value }))}
                >
                  {(family ?? []).map((m) => (
                    <option key={String(m.user.id)} value={String(m.user.id)}>
                      {m.displayName}
                    </option>
                  ))}
                </select>
              </div>
            )}
            <fieldset className="field plan-days">
              <legend>Days</legend>
              <div className="plan-day-row">
                {ALL_DAYS.map((d) => (
                  <button
                    key={d}
                    type="button"
                    className={`plan-day${draft.days.includes(d) ? ' on' : ''}`}
                    aria-pressed={draft.days.includes(d)}
                    aria-label={dayName(d)}
                    onClick={() => toggleDay(d)}
                  >
                    {dayName(d, false)}
                  </button>
                ))}
              </div>
            </fieldset>
            <div className="field">
              <label htmlFor={`${ids}-time`}>Time</label>
              <input
                id={`${ids}-time`}
                className="input plan-time"
                type="time"
                value={draft.time}
                step={300}
                onChange={(e) => setDraft((d) => ({ ...d, time: e.target.value }))}
              />
            </div>
            <div className="field">
              <label htmlFor={`${ids}-note`}>Note (optional)</label>
              <input
                id={`${ids}-note`}
                className="input"
                value={draft.note}
                maxLength={120}
                placeholder="Ask about the doctor's visit"
                onChange={(e) => setDraft((d) => ({ ...d, note: e.target.value }))}
              />
            </div>
            <div className="btn-row">
              <button type="submit" className="btn btn-primary" disabled={saving || problem !== null}>
                {saving ? 'Saving…' : editing ? 'Save changes' : 'Plan this call'}
              </button>
              {editing && (
                <button
                  type="button"
                  className="btn btn-ghost"
                  onClick={() => {
                    setEditing(null)
                    setDraft(EMPTY)
                  }}
                >
                  Cancel
                </button>
              )}
            </div>
            {problem && draft.withId !== '' && <p className="faint small">{problem}</p>}
          </form>
        )}
      </section>

      <section className="card settings-card" aria-labelledby={`${ids}-list`}>
        <h2 className="card-title" id={`${ids}-list`}>
          Your plans
        </h2>
        {loadError && <Notice onRetry={() => setReload((n) => n + 1)}>Your plans didn't load. {loadError}</Notice>}
        {!list && !loadError && <SkeletonGroup label="Loading your plans…" className="plan-list">
          {[0, 1].map((i) => <div className="plan-row" key={i}><div className="plan-main"><Bone w="38%" h="1em" /><Bone w="56%" h="0.85em" /><Bone w="32%" h="0.8em" /></div><div className="btn-row"><Bone w="8em" h="40px" /><Bone w="5em" h="40px" /></div></div>)}
        </SkeletonGroup>}
        {list && list.schedules.length === 0 && (
          <EmptyState art="calls" compact>
            <p className="muted">
              {family?.length || editing
                ? 'No plans yet. Plan a weekly call above and Saath reminds you when it is time.'
                : 'No plans yet.'}
            </p>
            <article className="page-example schedule-example" aria-label="Example weekly call plan">
              <span className="page-example-label">Example</span>
              <p><strong>Every Sunday · 7:00 pm</strong></p>
              <span className="faint">
                {family?.length || editing
                  ? 'Choose a person, day and time in the form above.'
                  : 'Plans open up after your first call.'}
              </span>
            </article>
          </EmptyState>
        )}
        {list && list.schedules.length > 0 && <ul className="plan-list">{list.schedules.map(row)}</ul>}
        {list && list.shared.length > 0 && (
          <>
            <h3 className="settings-label plan-shared-title">Plans family made with you</h3>
            <ul className="plan-list">{list.shared.map(row)}</ul>
          </>
        )}
      </section>
    </div>
  )
}
