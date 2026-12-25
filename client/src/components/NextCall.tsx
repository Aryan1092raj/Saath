import { useEffect, useState } from 'react'
import { describeError, type User } from '../lib/api'
import { callAndRing, elderApi, formatNext, type Ring, type Schedule } from '../lib/elderApi'
import { PhoneIcon } from './Icons'

/**
 * Home's planned-call line: "Next call: Sunday 7 pm with Nani", a nudge when a planned
 * call was missed (it counts with the streak nudges), and the way into planning.
 * Shows nothing until plans load; a failure just leaves the plan button.
 */
export function NextCall({
  user,
  onOpenSchedules,
  onEnterCall,
  onRinging,
}: {
  user: User
  onOpenSchedules?: () => void
  onEnterCall: (code: string) => void
  onRinging?: (ring: Ring, name: string) => void
}) {
  const [next, setNext] = useState<Schedule | null>(null)
  const [missed, setMissed] = useState<Schedule[]>([])
  const [calling, setCalling] = useState<number | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    elderApi.schedules(user.id).then(
      (s) => {
        if (!alive) return
        setNext(s.next)
        setMissed([...s.schedules, ...s.shared].filter((x) => x.missed))
      },
      () => undefined,
    )
    return () => {
      alive = false
    }
  }, [user.id])

  const call = async (s: Schedule) => {
    setCalling(s.id)
    setError(null)
    try {
      const { code, ring } = await callAndRing(user.id, s.withUser.id)
      if (ring) onRinging?.(ring, s.displayName)
      onEnterCall(code)
    } catch (err) {
      setError(describeError(err))
    } finally {
      setCalling(null)
    }
  }

  if (!next && missed.length === 0 && !onOpenSchedules) return null

  return (
    <div className="card next-call" aria-label="Planned calls">
      {next ? (
        <p className="next-call-line">
          <PhoneIcon width={18} height={18} className="tint-them" />
          <span>
            <span className="faint">Next call: </span>
            <strong>
              {formatNext(next.nextAt)} with {next.displayName}
            </strong>
          </span>
        </p>
      ) : (
        <p className="next-call-line">
          <PhoneIcon width={18} height={18} className="tint-them" />
          <span>Plan a weekly call, and Saath will remind you both.</span>
        </p>
      )}
      {missed.map((s) => (
        <div className="next-call-missed" key={s.id}>
          <span>
            You missed your planned call with <strong>{s.displayName}</strong>.
          </span>
          <button type="button" className="btn btn-primary btn-sm" onClick={() => call(s)} disabled={calling !== null}>
            <PhoneIcon /> {calling === s.id ? 'Ringing…' : 'Call now'}
          </button>
        </div>
      ))}
      {error && (
        <p className="faint" role="alert">
          {error}
        </p>
      )}
      {onOpenSchedules && (
        <button type="button" className="btn btn-ghost btn-sm next-call-plan" onClick={onOpenSchedules}>
          {next ? 'See and change plans' : 'Plan a call'}
        </button>
      )}
    </div>
  )
}
