import { useEffect, useId, useMemo, useState } from 'react'
import type { User } from '../lib/api'
import type { Schedule } from '../lib/elderApi'
import { dayAt, dayKey, familyTimeApi } from '../lib/familyTimeApi'
import { memoryApi } from '../lib/memoryApi'
import { entriesByDay, monthDays, type Planned } from '../lib/planCalendar'
import { wishesApi } from '../lib/wishesApi'
import { ArrowIcon, BackIcon } from './Icons'

const WEEKDAYS = monthDays(2027, 1).slice(0, 7) // any Monday to Sunday
const KIND = { call: 'Call', date: 'Special day', plan: 'From your week plan' } as const

const longDay = (key: string) => dayAt(key).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' })

/** A month of everything planned: calls, family times, birthdays, festivals and the Cowork week plan. */
export function PlanCalendar({ user, schedules }: { user: User; schedules: Schedule[] }) {
  const ids = useId()
  const today = dayKey(new Date())
  const [ahead, setAhead] = useState(0) // months after this one
  const [picked, setPicked] = useState(today)
  const [rest, setRest] = useState<Omit<Planned, 'schedules'>>({ times: [], dates: [], plan: [] })
  const [missing, setMissing] = useState(false)

  useEffect(() => {
    let alive = true
    const load = <T,>(work: Promise<T>, use: (got: T) => Partial<typeof rest>) =>
      work.then(
        (got) => alive && setRest((r) => ({ ...r, ...use(got) })),
        () => alive && setMissing(true),
      )
    void load(familyTimeApi.list(), (times) => ({ times }))
    void load(wishesApi.upcoming(user.id, 366), (dates) => ({ dates }))
    void load(memoryApi.get(user.id), (m) => ({ plan: m.plan?.items ?? [] }))
    return () => {
      alive = false
    }
  }, [user.id])

  const month = dayAt(`${today.slice(0, 8)}01`)
  month.setMonth(month.getMonth() + ahead)
  const [year, index] = [month.getFullYear(), month.getMonth()]
  const days = useMemo(() => monthDays(year, index), [year, index])
  const entries = useMemo(() => {
    const from = days[0] > today ? days[0] : today
    return entriesByDay({ schedules, ...rest }, from, days.at(-1)!)
  }, [schedules, rest, days, today])

  const move = (n: number) => {
    setAhead(ahead + n)
    setPicked(ahead + n === 0 ? today : dayKey(new Date(year, index + n, 1)))
  }
  const onDay = entries.get(picked) ?? []

  return (
    <section className="card settings-card plan-cal" aria-labelledby={`${ids}-title`}>
      <div className="plan-cal-head">
        <h2 className="card-title" id={`${ids}-title`} aria-live="polite">
          {month.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}
        </h2>
        <button type="button" className="icon-btn" aria-label="Previous month" onClick={() => move(-1)} disabled={ahead === 0}>
          <BackIcon />
        </button>
        <button type="button" className="icon-btn" aria-label="Next month" onClick={() => move(1)} disabled={ahead === 11}>
          <ArrowIcon />
        </button>
      </div>
      <div className="plan-cal-grid">
        {WEEKDAYS.map((d) => (
          <span key={d} className="faint small" aria-hidden="true">
            {dayAt(d).toLocaleDateString(undefined, { weekday: 'short' })}
          </span>
        ))}
        {days.map((d) => {
          const on = entries.get(d) ?? []
          if (dayAt(d).getMonth() !== index) return <span key={d} aria-hidden="true" />
          return (
            <button
              key={d}
              type="button"
              className={`plan-cal-day${d === today ? ' today' : ''}`}
              aria-pressed={d === picked}
              aria-current={d === today ? 'date' : undefined}
              aria-label={`${longDay(d)}, ${on.length ? `${on.length} planned` : 'nothing planned'}`}
              disabled={d < today}
              onClick={() => setPicked(d)}
            >
              {dayAt(d).getDate()}
              <span className="plan-cal-dots">
                {[...new Set(on.map((e) => e.kind))].map((k) => (
                  <i key={k} className={k} />
                ))}
              </span>
            </button>
          )
        })}
      </div>
      <div aria-live="polite">
        <h3 className="settings-label">{picked === today ? `Today, ${longDay(today)}` : longDay(picked)}</h3>
        {onDay.length === 0 ? (
          <p className="muted">Nothing planned.</p>
        ) : (
          <ul className="plan-cal-list">
            {onDay.map((e) => (
              <li key={`${e.kind}-${e.text}`}>
                <i className={e.kind} />
                <span>
                  {e.text}
                  <span className="muted small">{KIND[e.kind]}</span>
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
      {missing && <p className="muted small">Some dates didn't load, so this month may not show everything.</p>}
    </section>
  )
}
