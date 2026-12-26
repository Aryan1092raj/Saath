import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { describeError, type Id } from '../lib/api'
import { familyCode, inviteApi } from '../lib/chatApi'
import { contactLink, contactTarget, contactsApi, isSavedId, linkCheck, type SeenLink } from '../lib/contactsApi'
import { RelationChips } from './Family'
import { CopyIcon, ShareIcon } from './Icons'
import { Notice } from './Notice'

/** Send your lasting link, or open theirs, check who it is and save them. */
export function ContactAdd({ link, title, focus, onSaved, onAsked }: {
  link: string | null
  title: string
  /** Opened by a button, so the keyboard moves here. */
  focus: boolean
  onSaved: (id: Id) => void
  onAsked: () => void
}) {
  const [mine, setMine] = useState<string | null>(null)
  const [pasted, setPasted] = useState('')
  const [opened, setOpened] = useState<(SeenLink & { code: string }) | null>(null)
  const [nickname, setNickname] = useState('')
  const [replacing, setReplacing] = useState(false)
  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [pasteError, setPasteError] = useState<string | null>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const state = opened?.state

  useEffect(() => {
    if (focus || state) heading.current?.focus()
  }, [focus, state])

  useEffect(() => {
    let alive = true
    contactsApi.myLink().then(
      (code) => alive && setMine(contactLink(code)),
      (err) => alive && setError(describeError(err)),
    )
    return () => {
      alive = false
    }
  }, [])

  const run = useCallback(async (work: () => Promise<void>, failed: (message: string) => void = setError) => {
    setBusy(true)
    setError(null)
    setPasteError(null)
    try {
      await work()
    } catch (err) {
      failed(describeError(err))
    } finally {
      setBusy(false)
    }
  }, [])

  const look = useCallback(
    (code: string, failed?: (message: string) => void) =>
      run(async () => {
        const seen = await contactsApi.see(code)
        if (seen.state === 'saved') onSaved(seen.user.id)
        else setOpened({ ...seen, code })
      }, failed),
    [run, onSaved],
  )

  useEffect(() => {
    if (link) void look(link)
  }, [link, look])

  const paste = (e: FormEvent) => {
    e.preventDefault()
    const target = contactTarget(pasted)
    const week = pasted.includes('family=') ? familyCode(pasted) : null
    if (week) void run(async () => onSaved((await linkCheck(inviteApi.accept(week))).user.id), setPasteError)
    else if (target && isSavedId(target)) onSaved(target)
    else if (target) void look(target, setPasteError)
    else setPasteError('That is not a Saath link. Ask them to copy it from their Contacts page.')
  }

  const save = (e: FormEvent) => {
    e.preventDefault()
    if (!opened) return
    void run(async () => {
      const seen = await contactsApi.ask(opened.code, nickname.trim())
      if (seen.state === 'saved') onSaved(seen.user.id)
      else {
        setOpened({ ...seen, code: opened.code })
        onAsked()
      }
    })
  }

  const copy = async () => {
    if (!mine) return
    try {
      await navigator.clipboard.writeText(mine)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 2000)
    } catch {
      setError(`Copy this link yourself: ${mine}`)
    }
  }

  const share = async () => {
    if (!mine) return
    if (!navigator.share) return copy()
    try {
      await navigator.share({ title: 'Saath', text: 'Save me as a contact on Saath', url: mine })
    } catch {
      /* they closed the share sheet */
    }
  }

  return (
    <section className="card family-connect" aria-label="Add a contact">
      {(!opened || state === 'waiting') && (
        <h2 className="h2 contact-title" ref={heading} tabIndex={-1}>
          {title}
        </h2>
      )}
      {error && <Notice onClose={() => setError(null)}>{error}</Notice>}
      {opened?.state === 'waiting' && (
        <Notice kind="ok">Request sent. {opened.user.name} joins your contacts once they accept.</Notice>
      )}
      {opened && opened.state !== 'waiting' && (
        <form className="contact-save" onSubmit={save}>
          <h2 className="h2 contact-title" ref={heading} tabIndex={-1}>
            Add {opened.user.name}
          </h2>
          <p className="muted">
            {opened.state === 'asked_you'
              ? `${opened.user.name} already asked to add you, so you connect at once.`
              : `${opened.user.name} gets a request. You can call each other once they accept.`}
          </p>
          <label htmlFor="contact-name">
            What do you call them? <span className="faint">Only you see this.</span>
          </label>
          <RelationChips value={nickname} busy={busy} onPick={setNickname} />
          <div className="connect-paste">
            <input
              id="contact-name"
              className="input"
              value={nickname}
              maxLength={30}
              autoComplete="off"
              placeholder="Or type a name"
              onChange={(e) => setNickname(e.target.value)}
            />
            <button className="btn btn-primary" disabled={busy}>
              {busy ? 'Saving…' : opened.state === 'new' ? 'Send request' : 'Save contact'}
            </button>
            <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => setOpened(null)}>
              Cancel
            </button>
          </div>
        </form>
      )}
      {(!opened || opened.state === 'waiting') && (
        <div className="connect-ways">
          <div>
            <h3 className="connect-way">Your Saath link</h3>
            <p className="faint">It keeps working. People who open it can ask to add you, and you choose who to accept.</p>
            <div className="btn-row">
              <button type="button" className="btn btn-primary btn-sm" disabled={!mine} onClick={() => void share()}>
                <ShareIcon width={16} height={16} /> Share link
              </button>
              <button type="button" className="btn btn-ghost btn-sm" disabled={!mine} onClick={() => void copy()}>
                <CopyIcon width={16} height={16} /> {copied ? 'Copied' : 'Copy'}
              </button>
            </div>
            {replacing ? (
              <div className="contact-sure" role="group" aria-label="Get a new link">
                <p>The link you shared before stops working. Your contacts stay.</p>
                <div className="btn-row">
                  <button
                    type="button"
                    className="btn btn-ink btn-sm"
                    disabled={busy}
                    onClick={() =>
                      void run(async () => {
                        setMine(contactLink(await contactsApi.newLink()))
                        setReplacing(false)
                      })
                    }
                  >
                    Replace link
                  </button>
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => setReplacing(false)}>
                    Keep it
                  </button>
                </div>
              </div>
            ) : (
              <button type="button" className="btn-link" disabled={!mine} onClick={() => setReplacing(true)}>
                Get a new link
              </button>
            )}
          </div>
          <form onSubmit={paste}>
            <h3 className="connect-way">
              <label htmlFor="contact-link">Got their link?</label>
            </h3>
            <p className="faint">Paste it here to save them.</p>
            <div className="connect-paste">
              <input
                id="contact-link"
                className="input"
                value={pasted}
                autoComplete="off"
                spellCheck={false}
                placeholder="Paste link"
                aria-invalid={pasteError ? true : undefined}
                aria-describedby={pasteError ? 'contact-link-error' : undefined}
                onChange={(e) => {
                  setPasted(e.target.value)
                  setPasteError(null)
                }}
              />
              <button className="btn btn-ink btn-sm" disabled={busy || !pasted.trim()}>
                Open
              </button>
            </div>
            {pasteError && (
              <p className="contact-error" id="contact-link-error" role="alert">
                {pasteError}
              </p>
            )}
          </form>
        </div>
      )}
    </section>
  )
}
