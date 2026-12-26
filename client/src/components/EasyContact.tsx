import { useEffect, useState } from 'react'
import { ApiError, type Id } from '../lib/api'
import { contactsApi, isSavedId, type SeenLink } from '../lib/contactsApi'
import { easyT } from '../lib/easyI18n'
import type { LangCode } from '../lib/languages'
import '../contacts.css'

/** An opened contact link in easy mode: who it is, and one big button to add them. */
export function EasyContact({ link, lang, onDone, onSaved }: {
  link: string
  lang: LangCode
  onDone: () => void
  onSaved: (id: Id) => void
}) {
  const [seen, setSeen] = useState<SeenLink | null>(null)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<'deadLink' | 'tryAgain' | null>(null)

  useEffect(() => {
    if (isSavedId(link)) return onDone() // their tile is already on this page
    let alive = true
    contactsApi.see(link).then(
      (s) => alive && setSeen(s),
      (err) => {
        if (!alive) return
        if (err instanceof ApiError && err.status === 400) onDone() // their own link
        else setProblem(err instanceof ApiError ? 'tryAgain' : 'deadLink')
      },
    )
    return () => {
      alive = false
    }
  }, [link, onDone])

  const add = async () => {
    setBusy(true)
    setProblem(null)
    try {
      const now = await contactsApi.ask(link, '')
      setSeen(now)
      if (now.state === 'saved') onSaved(now.user.id)
    } catch (err) {
      setProblem(err instanceof ApiError ? 'tryAgain' : 'deadLink')
    } finally {
      setBusy(false)
    }
  }

  const asking = seen?.state === 'new' || seen?.state === 'asked_you'
  const name = seen?.user.name
  return (
    <section className="card contact-requests" aria-live="polite">
      {problem && <p>{easyT(lang, problem)}</p>}
      {!seen && !problem && <p>{easyT(lang, 'loading')}</p>}
      {asking && <h2 className="h2">{easyT(lang, 'addAsk', { name })}</h2>}
      {asking && <p className="muted">{easyT(lang, 'knowThem')}</p>}
      {seen && !asking && <p>{easyT(lang, seen.state === 'saved' ? 'connected' : 'asked', { name })}</p>}
      <div className="btn-row">
        {asking && (
          <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void add()}>
            {easyT(lang, 'accept')}
          </button>
        )}
        <button type="button" className="btn btn-ghost" disabled={busy} onClick={onDone}>
          {asking ? easyT(lang, 'decline') : 'OK'}
        </button>
      </div>
    </section>
  )
}
