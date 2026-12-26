import { useEffect, useState, type FormEvent } from 'react'
import { describeError, type User } from '../lib/api'
import { familyCode, familyLink, inviteApi } from '../lib/chatApi'
import { contactTarget, linkCheck } from '../lib/contactsApi'
import { CheckIcon, CopyIcon, ShareIcon } from './Icons'
import { Notice } from './Notice'

/** Send your family link, or paste theirs. Opening a link shows who sent it before anything is connected. */
export function FamilyConnect({
  invite = null,
  onConnected,
  onContactLink,
}: {
  /** The code from a family link that was opened. */
  invite?: string | null
  onConnected: (person: User) => void
  /** They pasted a lasting contact link, which Contacts opens. */
  onContactLink?: (target: string) => void
}) {
  const [mine, setMine] = useState<string | null>(null)
  const [from, setFrom] = useState<User | null>(null)
  const [pasted, setPasted] = useState('')
  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    const failed = (err: unknown) => alive && setError(describeError(err))
    inviteApi.mine().then((i) => alive && setMine(i.code), failed)
    if (invite) linkCheck(inviteApi.see(invite)).then((r) => alive && setFrom(r.user), failed)
    return () => {
      alive = false
    }
  }, [invite])

  const connect = async (code: string) => {
    setBusy(true)
    setError(null)
    try {
      const { user } = await linkCheck(inviteApi.accept(code))
      setFrom(null)
      setPasted('')
      onConnected(user)
    } catch (err) {
      setError(describeError(err))
    } finally {
      setBusy(false)
    }
  }

  const submit = (e: FormEvent) => {
    e.preventDefault()
    const code = familyCode(pasted)
    const contact = pasted.includes('contact=') ? contactTarget(pasted) : null
    if (contact && onContactLink) onContactLink(contact)
    else if (code) void connect(code)
    else setError('That is not a family link. Ask them to copy it from their Family page.')
  }

  const copy = async () => {
    if (!mine) return
    try {
      await navigator.clipboard.writeText(familyLink(mine))
      setCopied(true)
      window.setTimeout(() => setCopied(false), 2000)
    } catch {
      setError(`Copy this link yourself: ${familyLink(mine)}`)
    }
  }

  const share = async () => {
    if (!mine) return
    if (!navigator.share) return copy()
    try {
      await navigator.share({ title: 'Saath', text: 'Join my family on Saath', url: familyLink(mine) })
    } catch {
      /* closed */
    }
  }

  return (
    <section className="card family-connect" id="add-family" aria-labelledby="connect-title">
      <h2 className="h2" id="connect-title">
        Add family
      </h2>
      {error && <Notice onClose={() => setError(null)}>{error}</Notice>}
      {from && invite && (
        <div className="connect-from" role="status">
          <p>
            <strong>{from.name}</strong> wants to add you as family.
          </p>
          <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => void connect(invite)}>
            <CheckIcon width={16} height={16} /> {busy ? 'Connecting…' : 'Connect'}
          </button>
        </div>
      )}
      <div className="connect-ways">
        <div>
          <h3 className="connect-way">Send your link</h3>
          <p className="faint">They open it and you are connected. It works for 7 days.</p>
          <div className="btn-row">
            <button type="button" className="btn btn-primary btn-sm" disabled={!mine} onClick={() => void share()}>
              <ShareIcon width={16} height={16} /> Share link
            </button>
            <button type="button" className="btn btn-ghost btn-sm" disabled={!mine} onClick={() => void copy()}>
              <CopyIcon width={16} height={16} /> {copied ? 'Copied' : 'Copy'}
            </button>
          </div>
        </div>
        <form onSubmit={submit}>
          <h3 className="connect-way">
            <label htmlFor="family-link">Got their link?</label>
          </h3>
          <p className="faint">Paste it here.</p>
          <div className="connect-paste">
            <input
              id="family-link"
              className="input"
              value={pasted}
              autoComplete="off"
              spellCheck={false}
              placeholder="https://…?family="
              onChange={(e) => setPasted(e.target.value)}
            />
            <button className="btn btn-ink btn-sm" disabled={busy || !pasted.trim()}>
              Connect
            </button>
          </div>
        </form>
      </div>
    </section>
  )
}
