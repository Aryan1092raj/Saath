import { useEffect, useId, useState } from 'react'
import { describeError, type User } from '../lib/api'
import { dayKey, formatDay, dayAt } from '../lib/familyTimeApi'
import { memoryApi, type WeekPlan } from '../lib/memoryApi'

/** Home: the week the person's Cowork agent planned. Shows nothing until there is a plan. */
export function WeekPlanCard({ user, onOpenCalendar }: { user: User; onOpenCalendar?: () => void }) {
  const ids = useId()
  const [plan, setPlan] = useState<WeekPlan | null>(null)
  const [removing, setRemoving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    memoryApi.get(user.id).then(
      (m) => alive && setPlan(m.plan ?? null),
      () => undefined,
    )
    return () => {
      alive = false
    }
  }, [user.id])

  if (!plan) return null

  const remove = async () => {
    setRemoving(true)
    setError(null)
    try {
      await memoryApi.removePlan(user.id)
      setPlan(null)
    } catch (err) {
      setError(describeError(err))
    } finally {
      setRemoving(false)
    }
  }
  const today = dayKey(new Date())
  const left = plan.items.filter((i) => i.date >= today)

  return (
    <section className="card week-plan" aria-labelledby={`${ids}-title`}>
      <h2 className="card-title" id={`${ids}-title`}>
        Your family week
      </h2>
      <p>{plan.summary}</p>
      {left.length > 0 && (
        <ul>
          {left.map((i) => (
            <li key={`${i.date}-${i.text}`}>
              <strong>{i.date === today ? 'Today' : formatDay(dayAt(i.date).toISOString())}</strong>
              <span>{i.text}</span>
            </li>
          ))}
        </ul>
      )}
      {error && <p role="alert">{error}</p>}
      <div className="btn-row">
        {onOpenCalendar && (
          <button type="button" className="btn btn-ghost btn-sm" onClick={onOpenCalendar}>
            See the calendar
          </button>
        )}
        <button type="button" className="btn btn-ghost btn-sm" onClick={remove} disabled={removing}>
          {removing ? 'Removing…' : 'Remove plan'}
        </button>
        <span className="muted small">Planned by your Cowork agent</span>
      </div>
    </section>
  )
}
