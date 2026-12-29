import { questionsForOthers } from '../lib/questions'
import { useEffect, useMemo, useState } from 'react'
import { api, describeError, type User } from '../lib/api'
import { careApi, type UserCare } from '../lib/careApi'
import { callAndRing, type Ring } from '../lib/elderApi'
import { familyApi, type FamilyMember, type NoteTarget, type Streak } from '../lib/familyApi'
import { groupUpcoming, wishesApi, type Upcoming } from '../lib/wishesApi'
import { carePeople } from '../components/CareDot'
import { FamilyCircle, FamilyNext } from '../components/Family'
import { FamilyConnect } from '../components/FamilyConnect'
import { Notice } from '../components/Notice'
import { Bone, SkeletonGroup } from '../components/Skeleton'
import { WishesEntry } from '../components/WishesEntry'
import { prefersReducedMotion } from '../three/support'
import type { WishPreset } from './Wishes'
import '../family.css'

/** Everyone you call: who to call today, one row per person, what's coming up and things to ask. */
export function FamilyPage({
  user,
  focusId = null,
  invite = null,
  onInviteUsed,
  onContactLink,
  onEnterCall,
  onRinging,
  onHome,
  onRecordNote,
  onOpenCare,
  onOpenWishes,
  onOpenMemoryBook,
}: {
  user: User
  /** Someone picked on Home: their card is lit up and scrolled to. */
  focusId?: string | null
  /** The code from a family link that was opened. */
  invite?: string | null
  onInviteUsed?: () => void
  onContactLink?: (target: string) => void
  onEnterCall: (code: string) => void
  /** A ring this screen started, for the "Ringing…" banner. */
  onRinging?: (ring: Ring, name: string) => void
  onHome: () => void
  onRecordNote: (to: NoteTarget) => void
  onOpenCare: () => void
  onOpenWishes: (preset?: WishPreset) => void
  onOpenMemoryBook: () => void
}) {
  const [family, setFamily] = useState<FamilyMember[] | null>(null)
  const [familyError, setFamilyError] = useState<string | null>(null)
  // Bumped by "Try again" to load a failed list once more.
  const [familyTry, setFamilyTry] = useState(0)
  const [streak, setStreak] = useState<Streak | null>(null)
  const [care, setCare] = useState<UserCare | null>(null)
  const [upcoming, setUpcoming] = useState<Upcoming[]>([])
  const [starters, setStarters] = useState<string[]>([])
  const [callingId, setCallingId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  // Just connected: their card opens on "What do you call them?".
  const [nameId, setNameId] = useState<string | null>(null)
  const [adding, setAdding] = useState(false)
  const careByPerson = useMemo(() => carePeople(care), [care])

  useEffect(() => {
    let alive = true
    setFamilyError(null)
    familyApi.family(user.id).then(
      (f) => alive && setFamily(f),
      (err) => alive && setFamilyError(describeError(err)),
    )
    return () => {
      alive = false
    }
  }, [user.id, familyTry])

  // The rest is extra: a part that can't load just doesn't show.
  useEffect(() => {
    let alive = true
    const ignore = () => undefined
    familyApi.streak(user.id).then((s) => alive && setStreak(s), ignore)
    careApi.forUser(user.id).then((c) => alive && setCare(c), ignore)
    wishesApi.upcoming(user.id).then((u) => alive && setUpcoming(u), ignore)
    api.nextCall(user.id).then((s) => alive && setStarters(s), ignore)
    return () => {
      alive = false
    }
  }, [user.id])

  const loaded = family !== null
  useEffect(() => {
    if (!loaded || !focusId) return
    const card = document.getElementById(`member-${focusId}`)
    card?.scrollIntoView?.({ behavior: prefersReducedMotion() ? 'auto' : 'smooth', block: 'center' })
    card?.querySelector<HTMLButtonElement>('.family-actions button')?.focus({ preventScroll: true })
  }, [loaded, focusId])

  /** One tap: open a room, ring them and go in. The call screen shows the code if they can't pick up. */
  const call = async (who: { user: User; displayName: string }) => {
    setCallingId(String(who.user.id))
    setError(null)
    try {
      const { code, ring } = await callAndRing(user.id, who.user.id)
      if (ring) onRinging?.(ring, who.displayName)
      onEnterCall(code)
    } catch (err) {
      setError(describeError(err))
      setCallingId(null)
    }
  }

  const rename = async (m: FamilyMember, nickname: string) => {
    try {
      const saved = await familyApi.setNickname(user.id, m.user.id, nickname)
      setFamily((list) =>
        (list ?? []).map((f) =>
          f.user.id === m.user.id
            ? { ...f, nickname: saved.nickname, displayName: saved.displayName || saved.nickname || f.user.name }
            : f,
        ),
      )
    } catch (err) {
      setError(describeError(err))
      throw err
    }
  }

  const note = (who: NoteTarget) => onRecordNote({ user: who.user, displayName: who.displayName })

  const nudge = streak?.nudges.reduce<Streak['nudges'][number] | undefined>(
    (a, b) => (!a || (b.daysSince ?? 0) > (a.daysSince ?? 0) ? b : a),
    undefined,
  )
  const wish = streak && !nudge ? groupUpcoming(upcoming).find((u) => !u.wished) : undefined
  // A link that was opened, or nobody here yet: adding family is the thing to do, so it is always open.
  const mustAdd = invite !== null || family?.length === 0

  return (
    <div className="family-screen">
      <header className="page-head family-page-head">
        <h1 className="h1">Family</h1>
        {!mustAdd && (
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            aria-expanded={adding}
            aria-controls="add-family"
            onClick={() => setAdding((on) => !on)}
          >
            {adding ? 'Close' : 'Add family'}
          </button>
        )}
      </header>
      {error && <Notice onClose={() => setError(null)}>{error}</Notice>}

      {(mustAdd || adding) && (
        <FamilyConnect
          invite={invite}
          onContactLink={onContactLink}
          onConnected={(person) => {
            setAdding(false)
            setNameId(String(person.id))
            setFamilyTry((n) => n + 1)
            onInviteUsed?.()
          }}
        />
      )}

      <FamilyNext
        nudge={nudge}
        wish={wish}
        busy={callingId !== null}
        onCall={call}
        onNote={note}
        onWish={(u) => onOpenWishes({ userId: u.target.user.id, occasion: u.occasion })}
      />

      <div className="family-cols">
        <div className="home-family">
          {family ? (
            <FamilyCircle
              family={family}
              busyId={callingId}
              onCall={call}
              onNote={note}
              onRename={rename}
              highlightId={focusId}
              nameId={nameId}
              onStart={onHome}
              care={careByPerson}
              onOpenCare={onOpenCare}
            />
          ) : (
            <section className="card" aria-label="Your family">
              {familyError ? (
                <Notice onRetry={() => setFamilyTry((n) => n + 1)}>Your family list didn't load. {familyError}</Notice>
              ) : (
                <>
                  <div className="card-title"><h2 className="h2">Your family</h2></div>
                  <SkeletonGroup label="Loading your family…">
                    <ul className="family-grid">
                      {[0, 1].map((i) => (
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
                </>
              )}
            </section>
          )}
        </div>

        <div className="family-extras">
          <WishesEntry upcoming={upcoming} skip={wish?.key} onWish={onOpenWishes} onOpenBook={onOpenMemoryBook} />
          {questionsForOthers(starters).length > 0 && (
            <section className="card" aria-labelledby="starters-title">
              <h2 className="h2" id="starters-title">
                Talk about next time
              </h2>
              <ul className="ask-list">
                {questionsForOthers(starters).map((s, i) => (
                  <li key={i}>{s}</li>
                ))}
              </ul>
            </section>
          )}
        </div>
      </div>
    </div>
  )
}
