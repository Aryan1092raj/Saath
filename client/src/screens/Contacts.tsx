import { useCallback, useEffect, useRef, useState } from 'react'
import { describeError, type Id, type User } from '../lib/api'
import type { Chat } from '../lib/chatApi'
import { chatWith, contactsApi, findContacts, isSavedId, phoneContact, type ContactPerson } from '../lib/contactsApi'
import { callAndRing, saveFile, type Ring } from '../lib/elderApi'
import { familyApi, type FamilyMember } from '../lib/familyApi'
import { htmlLang, nativeName } from '../lib/languages'
import { Avatar } from '../components/Avatar'
import { ContactAdd } from '../components/ContactAdd'
import { ContactRequests } from '../components/ContactRequests'
import { EmptyState } from '../components/EmptyState'
import { NicknameForm } from '../components/Family'
import { PhoneIcon } from '../components/Icons'
import { Notice } from '../components/Notice'
import { Bone, SkeletonGroup } from '../components/Skeleton'
import '../family.css'
import '../chats.css'
import '../contacts.css'

/** Everyone you saved or called, A to Z, with every way to reach them. */
export function Contacts({
  user,
  link = null,
  onLinkUsed,
  onOpenChats,
  onEnterCall,
  onRinging,
  onLetter,
  onPlan,
}: {
  user: User
  /** From an opened contact link: someone's code, or the id of a contact you saved. */
  link?: string | null
  onLinkUsed: () => void
  onOpenChats: (chat?: Chat) => void
  onEnterCall: (code: string) => void
  onRinging?: (ring: Ring, name: string) => void
  onLetter: (id: Id) => void
  onPlan: (id: Id) => void
}) {
  const [contacts, setContacts] = useState<FamilyMember[] | null>(null)
  const [waiting, setWaiting] = useState<ContactPerson[]>([])
  const [loadError, setLoadError] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [search, setSearch] = useState('')
  const [adding, setAdding] = useState(link !== null && !isSavedId(link))
  const [open, setOpen] = useState<string | null>(null)
  const [step, setStep] = useState<'name' | 'remove' | null>(null)
  const [busy, setBusy] = useState(false)
  const [said, setSaid] = useState<string | null>(null)
  const jumpTo = useRef<string | null>(null)
  const saidRef = useRef<HTMLDivElement>(null)
  const lastStep = useRef(step)

  const load = useCallback(async () => {
    try {
      const [family, requests] = await Promise.all([familyApi.family(user.id), contactsApi.requests()])
      setContacts(family)
      setWaiting(requests.outgoing)
      setLoadError(null)
      return family
    } catch (err) {
      setLoadError(describeError(err))
      return null
    }
  }, [user.id])

  /** Opens one person's row, once they are in the list. */
  const show = useCallback(
    async (id: Id) => {
      onLinkUsed()
      const family = await load()
      if (!family) return
      if (!family.some((m) => String(m.user.id) === String(id))) {
        setError('This person is not in your contacts. Ask them for their Saath link.')
        return
      }
      setAdding(false)
      setSearch('')
      setStep(null)
      jumpTo.current = String(id)
      setOpen(String(id))
    },
    [load, onLinkUsed],
  )

  // The link is dealt with once; clearing it from the address must not load the page again.
  const first = useRef(link)
  useEffect(() => {
    if (first.current && isSavedId(first.current)) void show(first.current)
    else void load()
  }, [load, show])

  useEffect(() => {
    if (!open || jumpTo.current !== open) return
    jumpTo.current = null
    const row = document.getElementById(`contact-${open}`)
    row?.scrollIntoView?.({ block: 'center' })
    row?.querySelector<HTMLButtonElement>('.family-toggle')?.focus({ preventScroll: true })
  }, [open, contacts])

  const asked = () => {
    onLinkUsed()
    void load()
  }

  // Closing a step puts the keyboard back on the button that opened it.
  useEffect(() => {
    const was = lastStep.current
    lastStep.current = step
    if (was && !step && open) document.querySelector<HTMLElement>(`#contact-${open} .contact-${was}`)?.focus()
  }, [step, open])

  useEffect(() => {
    if (said) saidRef.current?.focus()
  }, [said])

  const run = async (work: () => Promise<void>) => {
    setBusy(true)
    setError(null)
    setSaid(null)
    try {
      await work()
    } catch (err) {
      setError(describeError(err))
    } finally {
      setBusy(false)
    }
  }

  const call = (m: FamilyMember) =>
    run(async () => {
      const { code, ring } = await callAndRing(user.id, m.user.id)
      if (ring) onRinging?.(ring, m.displayName)
      onEnterCall(code)
    })

  const row = (m: FamilyMember) => {
    const key = String(m.user.id)
    const isOpen = open === key
    return (
      <li key={key} id={`contact-${key}`} className="family-member">
        <div className="family-head">
          <button
            type="button"
            className="family-toggle"
            aria-expanded={isOpen}
            aria-controls={`contact-more-${key}`}
            onClick={() => {
              setOpen(isOpen ? null : key)
              setStep(null)
            }}
          >
            <Avatar name={m.displayName} them />
            <span className="family-who">
              <strong className="family-name">{m.displayName}</strong>
              {m.nickname && m.nickname !== m.user.name && <span className="faint">{m.user.name}</span>}
              <span className="family-lang" lang={htmlLang(m.user.language)}>
                {nativeName(m.user.language)}
              </span>
            </span>
            <svg className="family-chevron" viewBox="0 0 24 24" width={18} height={18} aria-hidden="true">
              <path d="m6 9 6 6 6-6" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
          <div className="family-actions">
            <button
              type="button"
              className="btn btn-ghost btn-sm family-call"
              disabled={busy}
              aria-label={`Call ${m.displayName}`}
              onClick={() => void call(m)}
            >
              <PhoneIcon /> <span className="family-word">Call</span>
            </button>
          </div>
        </div>
        {isOpen && (
          <div className="contact-more" id={`contact-more-${key}`}>
            {step === null && (
              <>
                <div className="btn-row">
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    disabled={busy}
                    onClick={() => void run(async () => onOpenChats(await chatWith(user, m.user)))}
                  >
                    Chat
                  </button>
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => onLetter(m.user.id)}>
                    Letter
                  </button>
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => onPlan(m.user.id)}>
                    Plan a call
                  </button>
                </div>
                <div className="contact-links">
                  <button
                    type="button"
                    className="btn-link"
                    onClick={() => {
                      saveFile(new Blob([phoneContact(m)], { type: 'text/vcard' }), `${m.displayName}.vcf`)
                      setSaid(`Downloaded. Open the file to add ${m.displayName}, with their Saath link, to your phone contacts.`)
                    }}
                  >
                    Save to phone
                  </button>
                  <button type="button" className="btn-link contact-name" onClick={() => setStep('name')}>
                    Change name
                  </button>
                  <button type="button" className="btn-link contact-remove" onClick={() => setStep('remove')}>
                    Remove
                  </button>
                </div>
              </>
            )}
            {step === 'name' && (
              <NicknameForm
                member={m}
                onCancel={() => setStep(null)}
                onSave={(name) =>
                  run(async () => {
                    await familyApi.setNickname(user.id, m.user.id, name)
                    await load()
                    setStep(null)
                  })
                }
              />
            )}
            {step === 'remove' && (
              <div className="contact-sure" role="group" aria-label={`Remove ${m.displayName}`}>
                <p>
                  Remove {m.displayName}? You won&apos;t be able to call or write to each other. Old calls, letters and shared chats stay.
                  To add them back, open a link from them.
                </p>
                <div className="btn-row">
                  <button
                    type="button"
                    className="btn btn-danger btn-sm"
                    disabled={busy}
                    onClick={() =>
                      void run(async () => {
                        await contactsApi.remove(m.user.id)
                        setOpen(null)
                        setStep(null)
                        await load()
                        setSaid(`${m.displayName} was removed.`)
                      })
                    }
                  >
                    Remove contact
                  </button>
                  <button type="button" className="btn btn-ghost btn-sm" autoFocus onClick={() => setStep(null)}>
                    Keep
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </li>
    )
  }

  const shown = findContacts(contacts ?? [], search)
  const none = contacts?.length === 0
  return (
    <div className="contacts">
      <header className="page-head family-page-head">
        <div>
          <h1 className="h1">Contacts</h1>
          <p className="muted">Everyone you can reach on Saath.</p>
        </div>
        {!none && (
          <button
            type="button"
            className={`btn ${adding ? 'btn-ghost' : 'btn-primary'}`}
            aria-expanded={adding}
            onClick={() => setAdding((v) => !v)}
          >
            {adding ? 'Close' : 'Add contact'}
          </button>
        )}
      </header>
      {error && <Notice onClose={() => setError(null)}>{error}</Notice>}
      {said && (
        <div ref={saidRef} tabIndex={-1} className="contact-said">
          <Notice kind="ok">{said}</Notice>
        </div>
      )}
      <ContactRequests onAccepted={() => void load()} />
      {(adding || none) && (
        <ContactAdd
          link={link && !isSavedId(link) ? link : null}
          title={none ? 'No contacts yet. Share your link or open theirs.' : 'Add a contact'}
          focus={adding && !link} onSaved={show} onAsked={asked} />
      )}
      {loadError && <Notice onRetry={() => void load()}>{loadError}</Notice>}
      {!contacts && !loadError && (
        <section className="card family-card" aria-label="Your contacts">
          <SkeletonGroup label="Loading your contacts…">
            <ul className="family-grid">
              {[0, 1, 2].map((i) => (
                <li key={i} className="family-member">
                  <div className="family-head">
                    <Bone w="36px" h="36px" round />
                    <span className="family-who">
                      <Bone w="45%" h="1.2em" />
                      <Bone w="30%" h="0.9em" />
                    </span>
                    <Bone w="36px" h="36px" round />
                  </div>
                </li>
              ))}
            </ul>
          </SkeletonGroup>
        </section>
      )}
      {contacts && (contacts.length > 0 || waiting.length > 0) && (
        <section className="card family-card" aria-label="Your contacts">
          {contacts.length > 1 && (
            <input
              type="search"
              className="input"
              aria-label="Search contacts"
              placeholder="Search contacts"
              value={search}
              autoComplete="off"
              enterKeyHint="search"
              onChange={(e) => setSearch(e.target.value)}
            />
          )}
          {shown.length > 0 && <ul className="family-grid">{shown.map(row)}</ul>}
          {contacts.length > 0 && shown.length === 0 && (
            <EmptyState art="search" compact>
              <p>No contact named “{search.trim()}”.</p>
              <p className="muted">Try another spelling, or add them with their Saath link.</p>
            </EmptyState>
          )}
          {waiting.length > 0 && !search && (
            <ul className="contact-waiting" aria-label="Requests you sent">
              {waiting.map((p) => (
                <li key={String(p.id)}>
                  <span className="muted">Waiting for {p.name} to accept</span>
                  <button
                    type="button"
                    className="btn-link"
                    disabled={busy}
                    aria-label={`Cancel request to ${p.name}`}
                    onClick={() =>
                      void run(async () => {
                        await contactsApi.cancel(p.id)
                        await load()
                        setSaid(`Request to ${p.name} cancelled.`)
                      })
                    }
                  >
                    Cancel request
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </div>
  )
}
