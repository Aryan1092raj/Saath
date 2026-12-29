import { useEffect, useRef, useState, type FormEvent } from 'react'
import { agoText, type FamilyMember, type Nudge, type Streak } from '../lib/familyApi'
import { htmlLang, nativeName } from '../lib/languages'
import { Avatar } from './Avatar'
import type { UpcomingRow } from '../lib/wishesApi'
import { MicIcon, PhoneIcon, SparkIcon } from './Icons'
import { OccasionIcon } from './OccasionIcon'
import { useCountUp } from '../hooks/useCountUp'
import { EmptyState } from './EmptyState'
import { CareDot, type PersonCare } from './CareDot'

/** Holds the streak's place until it loads, so the page below doesn't jump. */
export const StreakSlot = () => (
  <div className="streak-badge">
    <span className="streak-flame" aria-hidden="true" />
    <span className="streak-text">
      <strong>Your weekly streak</strong>
      <span className="faint">One call a week keeps it going</span>
    </span>
  </div>
)

/** "3-week family streak", with a dot per week for the last eight weeks. */
export function StreakBadge({ streak }: { streak: Streak }) {
  const weeks = streak.currentWeeks
  const shown = useCountUp(weeks)
  const label =
    weeks === 0
      ? 'Start a family streak this week'
      : `${weeks}-week family streak${streak.atRisk ? ', call this week to keep it' : ''}`
  return (
    <div className={`streak-badge${streak.atRisk ? ' at-risk' : ''}${weeks > 0 ? ' on' : ''}`} role="status" aria-label={label}>
      <span className="streak-flame" aria-hidden="true">
        {shown}
      </span>
      <span className="streak-text">
        <strong>{weeks === 0 ? 'No streak yet' : `${weeks} week${weeks === 1 ? '' : 's'} in a row`}</strong>
        <span className="faint">
          {weeks === 0
            ? 'One call a week keeps it going'
            : streak.atRisk
              ? 'Call someone this week to keep it'
              : 'You called family this week'}
        </span>
      </span>
      {streak.history.length > 0 && (
        <span className="streak-weeks" aria-hidden="true">
          {streak.history.map((w, i) => (
            <span
              key={w.weekStart}
              className={`streak-week${w.called ? ' called' : ''}`}
              title={w.weekStart}
              style={{ ['--i' as string]: i }}
            />
          ))}
        </span>
      )}
    </div>
  )
}

/** Entry to the voice-note inbox, with the unread count. */
export function NotesEntry({ unread, onOpen }: { unread: number; onOpen: () => void }) {
  return (
    <button type="button" className="notes-entry" onClick={onOpen} aria-label={`Voice notes, ${unread} unread`}>
      <MicIcon width={18} height={18} />
      <span>Voice notes</span>
      {unread > 0 && <span className="unread-badge">{unread > 99 ? '99+' : unread}</span>}
    </button>
  )
}

/** Gentle reminders for people not called in a week, with starters from the last call. */
export function NudgeList({
  nudges,
  busy,
  onCall,
  onNote,
}: {
  nudges: Nudge[]
  busy: boolean
  onCall: (n: Nudge) => void
  onNote?: (n: Nudge) => void
}) {
  if (nudges.length === 0) return null
  return (
    <section className="card nudge-card" aria-labelledby="nudge-title">
      <div className="card-title">
        <SparkIcon width={18} height={18} className="tint-them" />
        <h2 className="h2" id="nudge-title">
          It's been a while
        </h2>
      </div>
      <ul className="nudge-list">
        {nudges.map((n) => (
          <li key={String(n.user.id)} className="nudge">
            <p className="nudge-line">
              <strong>{n.displayName}</strong>{' '}
              <span className="muted">· last call {agoText(n.daysSince)}</span>
            </p>
            {n.starters.length > 0 ? (
              <ul className="nudge-starters">
                {n.starters.map((s, i) => (
                  <li key={i} className="chip">
                    Ask {n.displayName}: {s}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="faint">A quick hello is enough.</p>
            )}
            <div className="btn-row">
              <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => onCall(n)}>
                <PhoneIcon /> Call {n.displayName}
              </button>
              {onNote && (
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => onNote(n)}>
                  <MicIcon /> Send a voice note
                </button>
              )}
            </div>
          </li>
        ))}
      </ul>
    </section>
  )
}

const RELATIONS = [
  'Mummy', 'Papa', 'Dadi', 'Dada', 'Nani', 'Nana', 'Husband', 'Wife', 'Didi', 'Bhaiya', 'Son', 'Daughter',
]

/** What someone is to you. Only you see it: the same person can be Papa to one and Husband to another. */
export function RelationChips({ value, busy, onPick }: { value: string; busy: boolean; onPick: (relation: string) => void }) {
  return (
    <div className="relation-chips" role="group" aria-label="What are they to you?">
      {RELATIONS.map((r) => (
        <button key={r} type="button" aria-pressed={value === r} disabled={busy} onClick={() => onPick(r)}>
          {r}
        </button>
      ))}
    </div>
  )
}

export function NicknameForm({
  member,
  onSave,
  onCancel,
}: {
  member: FamilyMember
  onSave: (nickname: string) => Promise<void>
  onCancel: () => void
}) {
  const [value, setValue] = useState(member.nickname ?? '')
  const [saving, setSaving] = useState(false)
  const save = async (name: string) => {
    if (saving) return
    setSaving(true)
    try {
      await onSave(name.trim().slice(0, 30))
    } catch {
      /* Home shows what went wrong; the form stays open to try again */
    } finally {
      setSaving(false)
    }
  }
  const id = `nick-${String(member.user.id)}`
  return (
    <form
      className="nickname-form"
      onSubmit={(e: FormEvent) => {
        e.preventDefault()
        void save(value)
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault()
          e.stopPropagation()
          onCancel()
        }
      }}
    >
      <label htmlFor={id} className="nickname-ask">
        What do you call {member.user.name}? <span className="faint">Only you see this.</span>
      </label>
      <RelationChips
        value={value}
        busy={saving}
        onPick={(relation) => {
          setValue(relation)
          void save(relation)
        }}
      />
      <input
        id={id}
        className="input"
        value={value}
        maxLength={30}
        placeholder="Or type a name"
        autoComplete="off"
        onChange={(e) => setValue(e.target.value)}
        autoFocus
      />
      <button className="btn btn-ink btn-sm" disabled={saving}>
        {saving ? 'Saving…' : 'Save'}
      </button>
      <button type="button" className="btn btn-ghost btn-sm" onClick={onCancel}>
        Cancel
      </button>
    </form>
  )
}

/** The one thing to do today: the person not called for longest, or else the next wish. */
export function FamilyNext({
  nudge,
  wish,
  busy,
  onCall,
  onNote,
  onWish,
}: {
  nudge?: Nudge
  wish?: UpcomingRow
  busy: boolean
  onCall: (n: Nudge) => void
  onNote: (n: Nudge) => void
  onWish: (u: UpcomingRow) => void
}) {
  if (!nudge && !wish) return null
  return (
    <section className="card family-next" aria-labelledby="family-next-title">
      {nudge ? (
        <>
          <div className="family-next-who">
            <Avatar name={nudge.displayName} them />
            <div>
              <h2 className="h2" id="family-next-title">
                Call {nudge.displayName} today
              </h2>
              <p className="muted">Last call {agoText(nudge.daysSince)}</p>
            </div>
          </div>
          {nudge.starters.length > 0 ? (
            <ul className="ask-list">
              {nudge.starters.slice(0, 2).map((s, i) => (
                <li key={i}>{s}</li>
              ))}
            </ul>
          ) : (
            <p className="muted">A quick hello is enough.</p>
          )}
          <div className="btn-row">
            <button type="button" className="btn btn-primary" disabled={busy} onClick={() => onCall(nudge)}>
              <PhoneIcon /> Call {nudge.displayName}
            </button>
            <button type="button" className="btn btn-ghost" onClick={() => onNote(nudge)}>
              <MicIcon /> Send a voice note
            </button>
          </div>
        </>
      ) : (
        wish && (
          <>
            <div className="family-next-who">
              <OccasionIcon occasion={wish.occasion} width={28} height={28} />
              <div>
                <h2 className="h2" id="family-next-title">
                  {wish.text}
                </h2>
                <p className="muted">Send a warm wish in their language.</p>
              </div>
            </div>
            <div className="btn-row">
              <button type="button" className="btn btn-primary" onClick={() => onWish(wish)}>
                Send {wish.target.displayName} a wish
              </button>
            </div>
          </>
        )
      )}
    </section>
  )
}

/** Everyone you've called, newest first: one row each, with call and note. A tap on the row opens the rest. */
export function FamilyCircle({
  family,
  busyId,
  onCall,
  onNote,
  onRename,
  highlightId = null,
  nameId = null,
  onHighlight,
  onStart,
  care,
  onOpenCare,
}: {
  family: FamilyMember[]
  busyId: string | null
  onCall: (m: FamilyMember) => void
  onNote?: (m: FamilyMember) => void
  onRename: (m: FamilyMember, nickname: string) => Promise<void>
  /** Member lit up from elsewhere (the constellation); purely visual. */
  highlightId?: string | null
  /** Someone just added: their name form opens by itself. */
  nameId?: string | null
  /** Told when a card is pointed at or focused, so the constellation can match it. */
  onHighlight?: (id: string | null) => void
  /** With nobody yet: the empty state's button (Home takes you to "Start a call"). */
  onStart?: () => void
  /** Open care notes per person id; a dot shows on their card. */
  care?: Map<string, PersonCare>
  /** Opens the Care screen from a card's care dot. */
  onOpenCare?: () => void
}) {
  const [open, setOpen] = useState<string | null>(null)
  const [editing, setEditing] = useState<string | null>(null)
  useEffect(() => {
    if (nameId !== null && family.some((m) => String(m.user.id) === nameId)) {
      setOpen(nameId)
      setEditing(nameId)
    }
  }, [nameId, family])
  // When the name form closes, focus goes back to the button that opened it.
  const lastEdited = useRef<string | null>(null)
  useEffect(() => {
    if (editing !== null) {
      lastEdited.current = editing
      return
    }
    const key = lastEdited.current
    lastEdited.current = null
    if (key) document.getElementById(`member-${key}`)?.querySelector<HTMLButtonElement>('.family-rename')?.focus()
  }, [editing])
  return (
    <section className="card family-card" aria-labelledby="family-title">
      <div className="card-title">
        <h2 className="h2" id="family-title">
          Your family
        </h2>
      </div>
      {family.length === 0 ? (
        <EmptyState
          art="family"
          aside={
            <section className="family-first-steps" aria-labelledby="family-first-steps-title">
              <h3 className="h2" id="family-first-steps-title">How it starts</h3>
              <ol>
                <li>Start a call and share its code.</li>
                <li>When they join, they’ll appear in this list.</li>
                <li>Next time, call them from here.</li>
              </ol>
            </section>
          }
          action={
            onStart && (
              <button type="button" className="btn btn-ghost btn-sm" onClick={onStart}>
                <PhoneIcon width={16} height={16} /> Make your first call
              </button>
            )
          }
        >
          <p className="empty-title">Nobody here yet</p>
          <p className="muted">Everyone you call shows up here, so the next call is one tap away.</p>
        </EmptyState>
      ) : (
        <ul className="family-grid">
          {family.map((m) => {
            const key = String(m.user.id)
            const personCare = care?.get(key)
            const isOpen = open === key
            return (
              <li
                key={key}
                id={`member-${key}`}
                className={`family-member${highlightId === key ? ' is-hi' : ''}`}
                onPointerEnter={onHighlight ? () => onHighlight(key) : undefined}
                onPointerLeave={onHighlight ? () => onHighlight(null) : undefined}
                onFocus={onHighlight ? () => onHighlight(key) : undefined}
                onBlur={
                  onHighlight
                    ? (e) => {
                        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) onHighlight(null)
                      }
                    : undefined
                }
              >
                <div className="family-head">
                  <button
                    type="button"
                    className="family-toggle"
                    aria-expanded={isOpen}
                    aria-controls={`more-${key}`}
                    onClick={() => {
                      setOpen(isOpen ? null : key)
                      setEditing(null)
                    }}
                  >
                    <Avatar name={m.displayName} them />
                    <span className="family-who">
                      <strong className="family-name">
                        {m.displayName}
                        {m.unreadNotes > 0 && (
                          <span className="unread-badge" role="img" aria-label={`${m.unreadNotes} new voice ${m.unreadNotes === 1 ? 'note' : 'notes'}`}>
                            {m.unreadNotes}
                          </span>
                        )}
                      </strong>
                      {m.nickname && m.nickname !== m.user.name && <span className="faint">{m.user.name}</span>}
                      <span className="family-lang" lang={htmlLang(m.user.language)}>
                        {nativeName(m.user.language)}
                      </span>
                      <span className="family-meta muted">
                        {m.lastCallAt ? (
                          <>
                            <span className="family-word">Last call </span>
                            {agoText(m.daysSince)}
                          </>
                        ) : (
                          'No calls yet'
                        )}
                      </span>
                    </span>
                    <svg className="family-chevron" viewBox="0 0 24 24" width={18} height={18} aria-hidden="true">
                      <path d="m6 9 6 6 6-6" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                  </button>
                  {personCare && (
                    <CareDot name={m.displayName} count={personCare.count} kinds={personCare.kinds} onOpen={onOpenCare} />
                  )}
                  <div className="family-actions">
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm family-call"
                      disabled={busyId !== null}
                      onClick={() => onCall(m)}
                      aria-label={`Call ${m.displayName}`}
                    >
                      <PhoneIcon /> <span className="family-word">{busyId === key ? 'Opening…' : 'Call'}</span>
                    </button>
                    {onNote && (
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={() => onNote(m)}
                        aria-label={`Send ${m.displayName} a voice note`}
                      >
                        <MicIcon /> <span className="family-word">Note</span>
                      </button>
                    )}
                  </div>
                </div>
                {isOpen && (
                  <div className="family-more" id={`more-${key}`}>
                    <p className="muted">
                      {m.callCount} call{m.callCount === 1 ? '' : 's'} on Saath
                    </p>
                    {personCare && onOpenCare && (
                      <button type="button" className="btn-link" onClick={onOpenCare}>
                        See {personCare.count} care note{personCare.count === 1 ? '' : 's'}
                      </button>
                    )}
                    {editing === key ? (
                      <NicknameForm
                        member={m}
                        onCancel={() => setEditing(null)}
                        onSave={async (nick) => {
                          await onRename(m, nick)
                          setEditing(null)
                        }}
                      />
                    ) : (
                      <button type="button" className="btn-link family-rename" onClick={() => setEditing(key)}>
                        {m.nickname ? 'Change name' : 'What are they to you?'}
                      </button>
                    )}
                  </div>
                )}
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}
