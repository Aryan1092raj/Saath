import { useEffect, useState } from 'react'
import { describeError, type User } from '../lib/api'
import { careApi, type CareNote, type UserCare } from '../lib/careApi'
import { agoText, daysSinceIso } from '../lib/familyApi'
import { Avatar } from '../components/Avatar'
import { CareNoteCard } from '../components/CareNotes'
import { CareLantern } from '../components/CareLantern'
import { EmptyState, Tiles } from '../components/EmptyState'
import { Notice } from '../components/Notice'
import { Bone, SkeletonGroup } from '../components/Skeleton'
import { BackIcon, CheckIcon, MoonIcon, NoteIcon, ShieldIcon } from '../components/Icons'
import '../care.css'

/** Every open care note from past calls, grouped by person, with a way to tick them off. */
export function Care({ user, onBack }: { user: User; onBack: () => void }) {
  const [care, setCare] = useState<UserCare | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<number | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [loadTry, setLoadTry] = useState(0)

  useEffect(() => {
    let alive = true
    setLoadError(null)
    careApi.forUser(user.id).then(
      (c) => alive && setCare(c),
      (err) => {
        // Not "all clear": say the notes didn't load and offer to try again.
        if (alive) setLoadError(describeError(err))
      },
    )
    return () => {
      alive = false
    }
  }, [user.id, loadTry])

  const toggle = async (note: CareNote, done: boolean) => {
    if (busy !== null) return
    setBusy(note.id)
    try {
      const updated = await careApi.setDone(note.id, user.id, done)
      if (updated)
        setCare((c) => c && { ...c, notes: c.notes.map((n) => (n.id === note.id ? { ...n, done: updated.done } : n)) })
    } catch (err) {
      setError(describeError(err))
    } finally {
      setBusy(null)
    }
  }

  const groups = new Map<string, { name: string; notes: CareNote[] }>()
  for (const n of care?.notes ?? []) {
    const key = String(n.withUser?.id ?? 'other')
    const g = groups.get(key) ?? { name: n.withUser?.name ?? 'Someone', notes: [] }
    g.notes.push(n)
    groups.set(key, g)
  }
  const open = care?.notes.filter((n) => !n.done).length ?? 0

  return (
    <div className="care-screen">
      <button type="button" className="btn-link back" onClick={onBack}>
        <BackIcon /> Back
      </button>
      <header className="page-head care-head">
        <div className="care-head-copy">
          <h1 className="display">
            Things to <em>follow up</em>
          </h1>
          <p className="muted">
            After each call, Saath lists the health problems, low moods, promises and worries it heard. It can miss
            things.
          </p>
        </div>
        <CareLantern open={open} />
      </header>

      {error && <Notice onClose={() => setError(null)}>{error}</Notice>}

      {!care && loadError ? (
        <Notice onRetry={() => setLoadTry((n) => n + 1)}>Care notes didn't load. {loadError}</Notice>
      ) : !care ? (
        <SkeletonGroup label="Loading care notes…" className="care-loading">
          {[0, 1].map((i) => <section className="card care-group" key={i}><div className="care-group-head"><Bone w="44px" h="44px" round /><div><Bone w="8em" h="1.2em" /><Bone w="5em" h="0.8em" /></div></div><div className="care-list">{[0, 1].map((j) => <div className="care-note" key={j}><div className="care-note-head"><Bone w="32px" h="32px" round /><div className="care-note-title"><Bone w="9em" h="1em" /><Bone w="5em" h="0.8em" /></div></div><Bone w="92%" h="1em" /><Bone w="72%" h="1em" /><Bone w="7em" h="40px" /></div>)}</div></section>)}
        </SkeletonGroup>
      ) : care.notes.length === 0 ? (
        <EmptyState
          art="family"
          aside={
            <Tiles
              label="What Saath looks for"
              items={[
                { icon: <NoteIcon />, title: 'Health', text: '“My knee hurts again.” Ask how it is next time.' },
                { icon: <MoonIcon />, title: 'Low mood', text: '“The house feels quiet.” Maybe call sooner.' },
                { icon: <CheckIcon />, title: 'A promise', text: '“I will send the photos.” So it gets done.' },
                { icon: <ShieldIcon />, title: 'A worry', text: '“Someone asked for my OTP.” Check in today.' },
              ]}
            />
          }
        >
          <p>
            <strong>All clear.</strong> Nothing from your calls needs a follow-up right now.
          </p>
          <p className="faint">When one of these comes up in a call, it appears here with the line it came from.</p>
        </EmptyState>
      ) : (
        <>
          <p className="care-count mono">
            {open} open {open === 1 ? 'note' : 'notes'}
          </p>
          {[...groups.entries()].map(([key, g]) => (
            <section className="card care-group" key={key}>
              <div className="care-group-head">
                <Avatar name={g.name} them />
                <div>
                  <h2 className="h2">{g.name}</h2>
                  <span className="faint mono">{agoText(daysSinceIso(g.notes[0]?.callAt))}</span>
                </div>
              </div>
              <ul className="care-list">
                {g.notes.map((n) => (
                  <CareNoteCard key={n.id} note={n} busy={busy === n.id} onToggle={(d) => void toggle(n, d)} />
                ))}
              </ul>
            </section>
          ))}
        </>
      )}
    </div>
  )
}
