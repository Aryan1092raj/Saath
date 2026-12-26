import { useEffect, useRef, useState, type FormEvent } from 'react'
import { agoText, type FamilyMember, type Nudge, type Streak } from '../lib/familyApi'
import { htmlLang, nativeName } from '../lib/languages'
import { Avatar } from './Avatar'
import { MicIcon, PhoneIcon, SparkIcon } from './Icons'
import { useCountUp } from '../hooks/useCountUp'
import { EmptyState } from './EmptyState'
import { CareDot, type PersonCare } from './CareDot'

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

function NicknameForm({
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

/** Everyone you've called, newest first, with one-tap call again. */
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
  const [editing, setEditing] = useState<string | null>(null)
  useEffect(() => {
    if (nameId !== null && family.some((m) => String(m.user.id) === nameId)) setEditing(nameId)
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
        <span className="spacer" />
        {family.length > 0 && <span className="faint mono">{String(family.length).padStart(2, '0')}</span>}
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
        <ul className="family-grid" data-count={Math.min(family.length, 4)}>
          {family.map((m) => {
            const key = String(m.user.id)
            const personCare = care?.get(key)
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
                  <Avatar name={m.displayName} them />
                  <div className="family-who">
                    <strong className="family-name">
                      {m.displayName}
                      {m.unreadNotes > 0 && (
                        <span className="unread-badge" role="img" aria-label={`${m.unreadNotes} new voice notes`}>
                          {m.unreadNotes}
                        </span>
                      )}
                    </strong>
                    {m.nickname && m.nickname !== m.user.name && <span className="faint">{m.user.name}</span>}
                    <span className="family-lang" lang={htmlLang(m.user.language)}>
                      {nativeName(m.user.language)}
                    </span>
                  </div>
                  {personCare && (
                    <CareDot name={m.displayName} count={personCare.count} kinds={personCare.kinds} onOpen={onOpenCare} />
                  )}
                </div>
                <p className="family-meta faint mono">
                  {m.lastCallAt ? `Last call ${agoText(m.daysSince)}` : 'No calls yet'} · {m.callCount} call
                  {m.callCount === 1 ? '' : 's'}
                </p>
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
                  <div className="family-actions">
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      disabled={busyId !== null}
                      onClick={() => onCall(m)}
                    >
                      <PhoneIcon /> {busyId === key ? 'Opening…' : 'Call again'}
                    </button>
                    {onNote && (
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={() => onNote(m)}
                        aria-label={`Send ${m.displayName} a voice note`}
                      >
                        <MicIcon /> Note
                      </button>
                    )}
                    <button type="button" className="btn-link family-rename" onClick={() => setEditing(key)}>
                      {m.nickname ? 'Change name' : 'What are they to you?'}
                    </button>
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
