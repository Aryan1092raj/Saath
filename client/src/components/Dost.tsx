import { useState } from 'react'
import { describeError } from '../lib/api'
import { DostFace } from './DostFace'
import { PhoneIcon } from './Icons'
import { Notice } from './Notice'
import '../dost.css'

/** The name the server gives her in a call (backend/app/companion.py). */
export const DOST = 'Dost (AI)'

export { DostFace }

/** At the foot of each page: Dost, and one tap to call her. */
export function DostBuddy({ onCall }: { onCall: () => Promise<void> }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const call = async () => {
    setBusy(true)
    setError(null)
    try {
      await onCall()
    } catch (err) {
      setError(describeError(err))
    }
    setBusy(false)
  }
  return (
    <aside className="dost-buddy" aria-label="Dost, our AI friend">
      <DostFace />
      <div className="dost-words">
        <strong>No one free right now? Talk to me.</strong>
        <span className="muted">I'm Dost, an AI. I like a chat, any time of day.</span>
        {error && <Notice onClose={() => setError(null)}>{error}</Notice>}
      </div>
      <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => void call()}>
        <PhoneIcon /> {busy ? 'Calling…' : 'Call Dost'}
      </button>
    </aside>
  )
}
