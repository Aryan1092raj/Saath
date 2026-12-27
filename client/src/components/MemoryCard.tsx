import { useEffect, useId, useState } from 'react'
import { describeError, type Id } from '../lib/api'
import { memoryApi, type MemoryNote } from '../lib/memoryApi'

/** Settings: what Ask Saath and Dost remember, with a way to forget each thing. */
export function MemoryCard({ userId, onError }: { userId: Id; onError: (err: unknown) => void }) {
  const ids = useId()
  const [notes, setNotes] = useState<MemoryNote[] | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [busy, setBusy] = useState<number | null>(null)

  useEffect(() => {
    let alive = true
    memoryApi.get(userId).then(
      (m) => alive && setNotes(m.notes ?? []),
      (err) => alive && setProblem(describeError(err)),
    )
    return () => {
      alive = false
    }
  }, [userId])

  const forget = async (id: number) => {
    setBusy(id)
    try {
      await memoryApi.forget(userId, id)
      setNotes((all) => (all ?? []).filter((n) => n.id !== id))
    } catch (err) {
      onError(err)
    } finally {
      setBusy(null)
    }
  }

  return (
    <section className="card settings-card" aria-labelledby={`${ids}-title`}>
      <h2 className="card-title" id={`${ids}-title`}>
        What Saath remembers
      </h2>
      <p className="muted">
        Ask Saath and Dost share these notes, so you don't have to say things twice. Tell Ask Saath “remember that Nani
        likes morning calls”. After a hands-free call, Dost keeps up to three facts.
      </p>
      {problem && <p role="alert">These notes didn't load. {problem}</p>}
      {notes?.length === 0 && <p className="muted">Nothing yet.</p>}
      {notes && notes.length > 0 && (
        <ul className="settings-devices">
          {notes.map((n) => (
            <li key={n.id}>
              <span>
                <span>{n.text}</span>
                <span className="muted small">{n.source === 'dost' ? 'From a call with Dost' : 'You told Ask Saath'}</span>
              </span>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                aria-label={`Forget: ${n.text}`}
                onClick={() => forget(n.id)}
                disabled={busy !== null}
              >
                {busy === n.id ? 'Forgetting…' : 'Forget'}
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
