import { useEffect, useId, useState } from 'react'
import { accountApi } from '../lib/accountApi'
import type { Id } from '../lib/api'
import { agoText, daysSinceIso } from '../lib/familyApi'
import { CheckIcon, CopyIcon } from './Icons'

const ASK = 'Use Saath to plan my family week and save the plan.'

/** Settings: what to fill in to connect the person's own Sarvam Cowork agent, which can then plan their family week. */
export function CoworkCard({ userId, onError }: { userId: Id; onError: (err: unknown) => void }) {
  const ids = useId()
  const [key, setKey] = useState<{ lastUsedAt: string | null } | null>(null)
  const [secret, setSecret] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    accountApi.coworkKey(userId).then(
      (k) => alive && setKey(k),
      () => undefined,
    )
    return () => {
      alive = false
    }
  }, [userId])

  const run = async (work: () => Promise<void>) => {
    setBusy(true)
    try {
      await work()
    } catch (err) {
      onError(err)
    } finally {
      setBusy(false)
    }
  }
  const make = () =>
    run(async () => {
      setSecret(await accountApi.makeCoworkKey(userId))
      setKey({ lastUsedAt: null })
    })
  const remove = () =>
    run(async () => {
      await accountApi.removeCoworkKey(userId)
      setSecret(null)
      setKey(null)
    })
  const copy = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text)
      setCopied(id)
      window.setTimeout(() => setCopied(null), 2000)
    } catch {
      /* the box is selectable, so they can copy it by hand */
    }
  }

  // The labels are the ones on Cowork's own form, in its order.
  const boxes = [
    { id: 'name', label: 'Name', value: 'Saath' },
    { id: 'url', label: 'Server URL', value: `${window.location.origin}/api/cowork/mcp` },
    ...(secret ? [{ id: 'key', label: 'API key (shown only now)', value: secret }] : []),
    { id: 'ask', label: 'Message for your agent', value: ASK },
  ]

  return (
    <section className="card settings-card" aria-labelledby={`${ids}-title`}>
      <h2 className="card-title" id={`${ids}-title`}>
        Weekly plan with Sarvam Cowork
      </h2>
      <p className="muted">
        Your own Cowork agent looks at your family week and puts a short plan on your Home page and calendar: who to
        call, planned calls and birthdays. It never sees what was said in calls.
      </p>
      {key && (
        <>
          <ol className="muted cowork-steps">
            <li>In Cowork, open Connectors and add a custom MCP server.</li>
            <li>Copy the Name and Server URL from here. You can leave Description empty.</li>
            <li>
              Set Authentication to API key, then paste{' '}
              {secret ? 'the key below' : 'the key you copied. If you lost it, make a new one'}.
            </li>
            <li>Tick “I trust this server” and “Use in my chats”, then select Add and Test.</li>
            <li>Start a chat in Cowork and send the message below. To get a plan every week, schedule it for Sundays.</li>
          </ol>
          {boxes.map((b) => (
            <div className="field" key={b.id}>
              <label htmlFor={`${ids}-${b.id}`}>{b.label}</label>
              <div className="input-row">
                <input
                  id={`${ids}-${b.id}`}
                  className="input"
                  readOnly
                  value={b.value}
                  onFocus={(e) => e.target.select()}
                />
                <button type="button" className="btn btn-ghost" aria-label={`Copy: ${b.label}`} onClick={() => copy(b.id, b.value)}>
                  {copied === b.id ? <CheckIcon /> : <CopyIcon />} {copied === b.id ? 'Copied' : 'Copy'}
                </button>
              </div>
            </div>
          ))}
          <p className="muted small">
            {secret && 'Keep the key to yourself: anyone who has it can read your family week. '}
            {key.lastUsedAt ? `Cowork last looked ${agoText(daysSinceIso(key.lastUsedAt)) || 'recently'}.` : 'Cowork has not used this key yet.'}
          </p>
        </>
      )}
      <div className="btn-row">
        <button type="button" className="btn btn-ghost" onClick={make} disabled={busy}>
          {key ? 'Make a new key' : 'Connect Cowork'}
        </button>
        {key && (
          <button type="button" className="btn btn-ghost settings-danger-link" onClick={remove} disabled={busy}>
            Disconnect
          </button>
        )}
      </div>
    </section>
  )
}
