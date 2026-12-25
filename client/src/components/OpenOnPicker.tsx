import { useEffect, useId, useState } from 'react'
import type { User } from '../lib/api'
import { wishesApi, type Upcoming } from '../lib/wishesApi'
import '../family-extras.css'

const MAX_YEARS = 5
const SUGGESTIONS = 3

/** "2026-12-31" for a day counted from today, by the local calendar. */
export function dayFromToday(days: number, now: Date = new Date()): string {
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + days)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/** "14 Jan", with the year when it isn't this one. */
export function openDayText(at: string | null): string {
  const d = new Date(at ?? '')
  if (Number.isNaN(d.getTime())) return ''
  const year = d.getFullYear() === new Date().getFullYear() ? undefined : 'numeric'
  return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year })
}

/** When a letter may be opened: straight away, on a family day coming up, or on any later day. */
export function OpenOnPicker({
  user,
  to,
  toName,
  value,
  disabled,
  onChange,
}: {
  user: User
  to: User
  toName: string
  value: string
  disabled?: boolean
  onChange: (day: string) => void
}) {
  const id = useId()
  const [days, setDays] = useState<Upcoming[]>([])
  const tomorrow = dayFromToday(1)

  useEffect(() => {
    let alive = true
    wishesApi.upcoming(user.id, 90).then(
      (all) => alive && setDays(all.filter((u) => String(u.user.id) === String(to.id) && u.daysUntil > 0).slice(0, SUGGESTIONS)),
      () => undefined, // the date field still works without suggestions
    )
    return () => {
      alive = false
    }
  }, [user.id, to.id])

  return (
    <fieldset className="open-on" disabled={disabled}>
      <legend>When can {toName} open it?</legend>
      <div className="open-on-row">
        <button type="button" className="extra-chip" aria-pressed={value === ''} onClick={() => onChange('')}>
          Right away
        </button>
        {days.map((d) => (
          <button
            key={`${d.occasion}-${d.date}`}
            type="button"
            className="extra-chip"
            aria-pressed={value === d.date}
            onClick={() => onChange(d.date)}
          >
            {d.label} · {openDayText(`${d.date}T00:00`)}
          </button>
        ))}
      </div>
      <label className="open-on-date" htmlFor={id}>
        <span>Or pick a day</span>
        <input
          id={id}
          type="date"
          className="input"
          min={tomorrow}
          max={dayFromToday(365 * MAX_YEARS)}
          value={value}
          onChange={(e) => onChange(e.target.value)}
        />
      </label>
      {value && <p className="faint">It stays sealed until then. {toName} sees that a letter is waiting, but not what it says.</p>}
    </fieldset>
  )
}
