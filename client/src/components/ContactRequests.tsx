import { useEffect, useState } from 'react'
import { describeError } from '../lib/api'
import { contactsApi, type ContactPerson } from '../lib/contactsApi'
import { easyT } from '../lib/easyI18n'
import { htmlLang, nativeName, type LangCode } from '../lib/languages'
import { Avatar } from './Avatar'
import { Notice } from './Notice'
import '../contacts.css'

/** People who opened your contact link and are waiting for a yes. Nothing shows when there are none. */
export function ContactRequests({ lang = 'en-IN', onAccepted }: { lang?: LangCode; onAccepted?: () => void }) {
  const [people, setPeople] = useState<ContactPerson[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    contactsApi.requests().then(
      (r) => alive && setPeople(r.incoming),
      () => undefined, // the page it sits on works without it
    )
    return () => {
      alive = false
    }
  }, [])

  const answer = async (p: ContactPerson, accept: boolean) => {
    setBusy(true)
    setError(null)
    try {
      await contactsApi.answer(p.id, accept)
      setPeople((list) => list.filter((x) => x.id !== p.id))
      if (accept) onAccepted?.()
    } catch (err) {
      setError(describeError(err))
    } finally {
      setBusy(false)
    }
  }

  if (people.length === 0) return null
  return (
    <section className="card contact-requests" lang={htmlLang(lang)} aria-labelledby="contact-requests-title">
      <h2 className="h2" id="contact-requests-title">
        {easyT(lang, 'requests')}
      </h2>
      <p className="muted">{easyT(lang, 'knowThem')}</p>
      {error && <Notice onClose={() => setError(null)}>{error}</Notice>}
      <ul>
        {people.map((p) => (
          <li key={String(p.id)}>
            <Avatar name={p.name} them />
            <span className="family-who">
              <strong className="family-name">{p.name}</strong>
              <span className="family-lang" lang={htmlLang(p.language)}>
                {nativeName(p.language)}
              </span>
            </span>
            <span className="btn-row">
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={busy}
                aria-label={`${easyT(lang, 'accept')}: ${p.name}`}
                onClick={() => void answer(p, true)}
              >
                {easyT(lang, 'accept')}
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                disabled={busy}
                aria-label={`${lang === 'en-IN' ? 'Decline' : easyT(lang, 'decline')}: ${p.name}`}
                onClick={() => void answer(p, false)}
              >
                {lang === 'en-IN' ? 'Decline' : easyT(lang, 'decline')}
              </button>
            </span>
          </li>
        ))}
      </ul>
    </section>
  )
}
