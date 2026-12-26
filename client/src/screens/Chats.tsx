import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { describeError, type Id, type User } from '../lib/api'
import { chatApi, type Chat, type ChatMessage } from '../lib/chatApi'
import { familyApi, type FamilyMember } from '../lib/familyApi'
import { htmlLang, nativeName } from '../lib/languages'
import { Avatar } from '../components/Avatar'
import { FamilyTabs } from '../components/FamilyTabs'
import { BackIcon, NoteIcon } from '../components/Icons'
import { Notice } from '../components/Notice'
import { SkeletonList } from '../components/Skeleton'
import { useFamilyNames } from '../hooks/useFamilyNames'
import '../chats.css'

const LIST_POLL_MS = 10_000
const THREAD_POLL_MS = 4_000

const sameId = (a: Id, b: Id) => String(a) === String(b)

const clock = (iso: string) => {
  const d = new Date(iso)
  const today = d.toDateString() === new Date().toDateString()
  return d.toLocaleString(undefined, {
    ...(today ? {} : { day: 'numeric', month: 'short' }),
    hour: 'numeric',
    minute: '2-digit',
  })
}

/** Runs now and then again and again, but not while the tab is hidden. */
function usePoll(run: () => Promise<void>, ms: number) {
  useEffect(() => {
    let timer: number | undefined
    let alive = true
    const tick = async () => {
      if (!document.hidden) await run()
      if (alive) timer = window.setTimeout(tick, ms)
    }
    void tick()
    return () => {
      alive = false
      window.clearTimeout(timer)
    }
  }, [run, ms])
}

function PeoplePicker({
  people,
  picked,
  onPick,
}: {
  people: FamilyMember[]
  picked: Id[]
  onPick: (ids: Id[]) => void
}) {
  return (
    <ul className="chat-people">
      {people.map((m) => {
        const on = picked.some((id) => sameId(id, m.user.id))
        return (
          <li key={String(m.user.id)}>
            <label>
              <input
                type="checkbox"
                checked={on}
                onChange={() =>
                  onPick(on ? picked.filter((id) => !sameId(id, m.user.id)) : [...picked, m.user.id])
                }
              />
              <Avatar name={m.displayName} them />
              <span>{m.displayName}</span>
              <span className="faint" lang={htmlLang(m.user.language)}>
                {nativeName(m.user.language)}
              </span>
            </label>
          </li>
        )
      })}
    </ul>
  )
}

function NewChat({ onMade, onCancel, onOpenFamily, userId }: {
  userId: Id
  onMade: (chat: Chat) => void
  onCancel: () => void
  onOpenFamily: () => void
}) {
  const [family, setFamily] = useState<FamilyMember[] | null>(null)
  const [name, setName] = useState('')
  const [picked, setPicked] = useState<Id[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    let alive = true
    familyApi.family(userId).then(
      (f) => alive && setFamily(f),
      (err) => alive && setError(describeError(err)),
    )
    return () => {
      alive = false
    }
  }, [userId])

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      onMade(await chatApi.create(name, picked))
    } catch (err) {
      setError(describeError(err))
      setBusy(false)
    }
  }

  return (
    <form className="card chat-new" onSubmit={submit}>
      <h2 className="h2">New family chat</h2>
      {error && <Notice onClose={() => setError(null)}>{error}</Notice>}
      {!family && !error && <SkeletonList rows={2} avatar label="Loading your family…" />}
      {family?.length === 0 && (
        <>
          <p className="muted">Add someone to your family first. Then you can start a chat with them.</p>
          <div className="btn-row">
            <button type="button" className="btn btn-primary btn-sm" onClick={onOpenFamily}>
              Add family
            </button>
            <button type="button" className="btn btn-ghost btn-sm" onClick={onCancel}>
              Cancel
            </button>
          </div>
        </>
      )}
      {family && family.length > 0 && (
        <>
          <label className="chat-name" htmlFor="chat-name">
            Name
            <input
              id="chat-name"
              className="input"
              value={name}
              maxLength={40}
              autoComplete="off"
              placeholder="Our family"
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <fieldset className="chat-pick">
            <legend>Who is in it?</legend>
            <PeoplePicker people={family} picked={picked} onPick={setPicked} />
          </fieldset>
          <div className="btn-row">
            <button className="btn btn-primary btn-sm" disabled={busy || !name.trim() || picked.length === 0}>
              {busy ? 'Starting…' : 'Start chat'}
            </button>
            <button type="button" className="btn btn-ghost btn-sm" onClick={onCancel}>
              Cancel
            </button>
          </div>
        </>
      )}
    </form>
  )
}

function Thread({ user, chat, names, onBack }: {
  user: User
  chat: Chat
  names: Record<string, string>
  onBack: () => void
}) {
  const [members, setMembers] = useState(chat.members)
  const [messages, setMessages] = useState<ChatMessage[] | null>(null)
  const [more, setMore] = useState(false)
  const [draft, setDraft] = useState('')
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [adding, setAdding] = useState<FamilyMember[] | null>(null)
  const [picked, setPicked] = useState<Id[]>([])
  const [leaving, setLeaving] = useState(false)
  // The message last tried: sending the same words again after a failure keeps its key.
  const tried = useRef<{ text: string; key: string } | null>(null)
  const newest = useRef(0)
  const end = useRef<HTMLDivElement>(null)

  const merge = useCallback((fresh: ChatMessage[]) => {
    if (fresh.length > 0) newest.current = Math.max(newest.current, ...fresh.map((m) => m.id))
    setMessages((old) => {
      const known = new Set((old ?? []).map((m) => m.id))
      const added = fresh.filter((m) => !known.has(m.id))
      return old && added.length === 0 ? old : [...(old ?? []), ...added].sort((a, b) => a.id - b.id)
    })
  }, [])

  const load = useCallback(async () => {
    try {
      const first = newest.current === 0
      const page = await chatApi.read(chat.id, { after: newest.current })
      if (first) setMore(page.more)
      setMembers(page.members)
      merge(page.messages)
      setError(null)
    } catch (err) {
      setError(describeError(err))
    }
  }, [chat.id, merge])
  usePoll(load, THREAD_POLL_MS)

  const last = messages?.at(-1)?.id
  useEffect(() => {
    if (last) end.current?.scrollIntoView?.({ block: 'nearest' })
  }, [last])

  const earlier = async () => {
    try {
      const page = await chatApi.read(chat.id, { before: messages?.[0]?.id ?? 0 })
      setMore(page.more)
      merge(page.messages)
    } catch (err) {
      setError(describeError(err))
    }
  }

  const send = async (e: FormEvent) => {
    e.preventDefault()
    const text = draft.trim()
    if (!text || sending) return
    if (tried.current?.text !== text) tried.current = { text, key: crypto.randomUUID() }
    setSending(true)
    setError(null)
    try {
      const sent = await chatApi.send(chat.id, text, tried.current.key)
      tried.current = null
      setDraft('')
      // Not `merge`: someone else's message may have come in before this one, and the next poll must still find it.
      setMessages((old) => ((old ?? []).some((m) => m.id === sent.id) ? old : [...(old ?? []), sent]))
    } catch (err) {
      setError(describeError(err))
    } finally {
      setSending(false)
    }
  }

  const openAdd = async () => {
    try {
      setPicked([])
      setAdding((await familyApi.family(user.id)).filter((f) => !members.some((m) => sameId(m.id, f.user.id))))
    } catch (err) {
      setError(describeError(err))
    }
  }
  const add = async () => {
    try {
      setMembers((await chatApi.add(chat.id, picked)).members)
      setAdding(null)
    } catch (err) {
      setError(describeError(err))
    }
  }
  const leave = async () => {
    try {
      await chatApi.leave(chat.id)
      onBack()
    } catch (err) {
      setError(describeError(err))
      setLeaving(false)
    }
  }

  const nameOf = (id: Id) => names[String(id)] ?? members.find((m) => sameId(m.id, id))?.name ?? 'Someone who left'
  const others = members.filter((m) => !sameId(m.id, user.id))

  return (
    <section className="card chat-thread" aria-labelledby="chat-title">
      <header className="chat-head">
        <button type="button" className="icon-btn" aria-label="All chats" onClick={onBack}>
          <BackIcon />
        </button>
        <div>
          <h1 className="h2" id="chat-title">
            {chat.name}
          </h1>
          <p className="faint">{['You', ...others.map((m) => nameOf(m.id))].join(', ')}</p>
        </div>
        <button type="button" className="btn-link" onClick={() => void openAdd()}>
          Add people
        </button>
        <button type="button" className="btn-link" onClick={() => setLeaving(true)}>
          Leave
        </button>
      </header>
      {leaving && (
        <div className="chat-confirm" role="alertdialog" aria-label="Leave this chat?">
          <p>Leave this chat? The others keep it. You will not see it again.</p>
          <div className="btn-row">
            <button type="button" className="btn btn-ink btn-sm" onClick={() => void leave()}>
              Leave chat
            </button>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setLeaving(false)}>
              Stay
            </button>
          </div>
        </div>
      )}
      {adding && (
        <div className="chat-confirm">
          {adding.length === 0 ? (
            <p>Everyone in your family list is here already.</p>
          ) : (
            <PeoplePicker people={adding} picked={picked} onPick={setPicked} />
          )}
          <div className="btn-row">
            {adding.length > 0 && (
              <button type="button" className="btn btn-primary btn-sm" disabled={!picked.length} onClick={() => void add()}>
                Add
              </button>
            )}
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setAdding(null)}>
              Close
            </button>
          </div>
        </div>
      )}
      {error && <Notice onClose={() => setError(null)}>{error}</Notice>}
      <div className="chat-log" role="log" aria-label="Messages" tabIndex={0}>
        {!messages && !error && <SkeletonList rows={3} label="Loading messages…" />}
        {more && (
          <button type="button" className="btn-link chat-earlier" onClick={() => void earlier()}>
            Show earlier messages
          </button>
        )}
        {messages?.length === 0 && (
          <p className="muted chat-empty">Say hello. Each person reads it in their own language.</p>
        )}
        {messages?.map((m) => {
          const mine = sameId(m.sender_id, user.id)
          return (
            <article key={m.id} className={`chat-msg${mine ? ' mine' : ''}`}>
              {!mine && <strong className="chat-from">{nameOf(m.sender_id)}</strong>}
              <p lang={htmlLang(m.language)}>{m.text}</p>
              {m.original && (
                <details>
                  <summary>Written in {nativeName(m.original.language)}</summary>
                  <p lang={htmlLang(m.original.language)}>{m.original.text}</p>
                </details>
              )}
              <time dateTime={m.created_at}>{clock(m.created_at)}</time>
            </article>
          )
        })}
        <div ref={end} />
      </div>
      <form className="chat-write" onSubmit={send}>
        <input
          className="input"
          aria-label="Your message"
          lang={htmlLang(user.language)}
          value={draft}
          maxLength={1000}
          autoComplete="off"
          placeholder="Write in your language"
          onChange={(e) => setDraft(e.target.value)}
        />
        <button className="btn btn-primary" disabled={sending || !draft.trim()}>
          {sending ? 'Sending…' : 'Send'}
        </button>
      </form>
    </section>
  )
}

/** Family chats: everyone writes and reads in their own language. */
export function Chats({
  user,
  initial = null,
  onOpenFamily,
  onOpenContacts,
}: {
  user: User
  /** A chat to open at once, picked from a contact. */
  initial?: Chat | null
  onOpenFamily: () => void
  onOpenContacts?: () => void
}) {
  const names = useFamilyNames(user.id)
  const [chats, setChats] = useState<Chat[] | null>(null)
  const [open, setOpen] = useState<Chat | null>(initial)
  const [making, setMaking] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      setChats(await chatApi.list())
      setError(null)
    } catch (err) {
      setError(describeError(err))
    }
  }, [])
  usePoll(load, LIST_POLL_MS)

  if (open)
    return (
      <Thread
        key={open.id}
        user={user}
        chat={open}
        names={names}
        onBack={() => {
          setOpen(null)
          void load()
        }}
      />
    )

  return (
    <div className="chats">
      <header className="page-head chats-head">
        <div>
          <h1 className="h1">Family</h1>
          <p className="muted">Write in your language. Each person reads it in theirs.</p>
        </div>
        {!making && chats && chats.length > 0 && (
          <button type="button" className="btn btn-primary" onClick={() => setMaking(true)}>
            New chat
          </button>
        )}
      </header>
      <FamilyTabs current="chats" onPeople={onOpenFamily} onContacts={onOpenContacts} />
      {error && <Notice onRetry={() => void load()}>{error}</Notice>}
      {making && (
        <NewChat userId={user.id} onMade={setOpen} onCancel={() => setMaking(false)} onOpenFamily={onOpenFamily} />
      )}
      {!chats && !error && (
        <section className="card">
          <SkeletonList rows={2} avatar label="Loading your chats…" />
        </section>
      )}
      {!making && chats?.length === 0 && (
        <section className="card chat-start">
          <NoteIcon width={32} height={32} className="tint-them" />
          <h2 className="h2">One chat for the whole family</h2>
          <p className="muted">
            You write in English, Papa reads it in Hindi and Paati reads it in Tamil. No one has to switch languages.
          </p>
          <button type="button" className="btn btn-primary" onClick={() => setMaking(true)}>
            Start a family chat
          </button>
        </section>
      )}
      {chats && chats.length > 0 && (
        <ul className="chat-list">
          {chats.map((c) => (
            <li key={c.id}>
              <button type="button" className="card" onClick={() => setOpen(c)}>
                <Avatar name={c.name} them />
                <span className="chat-row">
                  <strong>{c.name}</strong>
                  <span className="muted" lang={c.last ? htmlLang(c.last.language) : undefined}>
                    {c.last?.text ?? 'No messages yet'}
                  </span>
                </span>
                {c.unread > 0 && (
                  <span className="unread-badge" role="img" aria-label={`${c.unread} new messages`}>
                    {c.unread > 99 ? '99+' : c.unread}
                  </span>
                )}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
