import { useEffect, useState } from 'react'
import { api, describeError, type PastCall, type User } from '../lib/api'
import { htmlLang, nativeName } from '../lib/languages'
import { EmptyState } from '../components/EmptyState'
import { Notice } from '../components/Notice'
import { Bone, SkeletonGroup } from '../components/Skeleton'
import '../family.css'

function formatWhen(iso: string | null): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })
}

/** Every past call with the little memory Saath wrote for it. */
export function History({ user, onHome }: { user: User; onHome: () => void }) {
  const [calls, setCalls] = useState<PastCall[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  // Bumped by "Try again" to load a failed list once more.
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let alive = true
    setError(null)
    api.pastCalls(user.id).then(
      (c) => alive && setCalls(c),
      (err) => alive && setError(describeError(err)),
    )
    return () => {
      alive = false
    }
  }, [user.id, attempt])

  return (
    <div className="history-screen">
      <header className="page-head">
        <h1 className="h1">Past calls</h1>
        <p className="muted">What you talked about, call by call.</p>
      </header>
      <section className="past-card" aria-label="Past calls">
        {error ? (
          <Notice onRetry={() => setAttempt((n) => n + 1)}>Past calls didn't load. {error}</Notice>
        ) : calls === null ? (
          <SkeletonGroup label="Loading past calls…" className="history-list">
            {[0, 1, 2].map((i) => <div className="card" key={i}><div className="call-meta"><Bone w="7em" h="1em" /><Bone w="5em" h="0.8em" /><span className="spacer" /><Bone w="4em" h="1.5em" round /></div><Bone w="94%" h="1em" /><Bone w="68%" h="1em" /><Bone w="6em" h="0.8em" /></div>)}
          </SkeletonGroup>
        ) : calls.length === 0 ? (
          <EmptyState
            art="calls"
            aside={
              <article className="page-example history-example" aria-label="Example past call">
                <span className="page-example-label">Example</span>
                <strong>A past call</strong>
                <p>After a call, you’ll find a short note here about what you talked about.</p>
              </article>
            }
            action={
              <button type="button" className="btn btn-primary" onClick={onHome}>
                Start a call
              </button>
            }
          >
            <p className="muted">No calls yet. Your first one will show up here with a little memory of what you talked about.</p>
          </EmptyState>
        ) : (
          <ul className="history-list">
            {calls.map((c, i) => (
              <li className="card" key={`${c.code}-${i}`}>
                <div className="call-meta">
                  <span>{c.with_name ? `With ${c.with_name}` : 'Call'}</span>
                  {c.with_language && (
                    <span className="faint" lang={htmlLang(c.with_language)}>
                      {nativeName(c.with_language)}
                    </span>
                  )}
                  <span className="spacer" />
                  {c.mood && <span className="mood-tag">{c.mood}</span>}
                </div>
                {c.summary && <p className="muted">{c.summary}</p>}
                {formatWhen(c.when) && <span className="faint mono">{formatWhen(c.when)}</span>}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  )
}
