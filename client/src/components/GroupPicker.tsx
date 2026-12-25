import { useEffect, useId, useState, type ReactNode } from 'react'
import { describeError } from '../lib/api'
import { familyGroupsApi, type FamilyGroup } from '../lib/familyTimeApi'
import { Notice } from './Notice'

const NAME_MAX = 40

const sameSet = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x))

/**
 * Saved groups around the list of people to ask (the children). A tap on a group picks its
 * people; the people picked now can be saved as a new group, or as a change to an old one.
 */
export function GroupPicker({
  everyone,
  who,
  onWho,
  children,
}: {
  /** Ids of everyone who can be asked. */
  everyone: string[]
  who: string[]
  onWho: (ids: string[]) => void
  children: ReactNode
}) {
  const ids = useId()
  const [groups, setGroups] = useState<FamilyGroup[]>([])
  const [loadError, setLoadError] = useState<string | null>(null)
  const [reload, setReload] = useState(0)
  /** The group being named: id null is a new one. */
  const [draft, setDraft] = useState<{ id: number | null; name: string } | null>(null)
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    setLoadError(null)
    familyGroupsApi.list().then(
      (g) => alive && setGroups(g),
      (err) => alive && setLoadError(describeError(err)),
    )
    return () => {
      alive = false
    }
  }, [reload])

  const peopleOf = (g: FamilyGroup) => g.member_ids.map(String).filter((id) => everyone.includes(id))
  const active = groups.find((g) => sameSet(peopleOf(g), who))

  const open = (next: typeof draft) => {
    setDraft(next)
    setConfirming(false)
    setError(null)
  }

  const run = async (work: () => Promise<void>) => {
    setBusy(true)
    setError(null)
    try {
      await work()
      open(null)
    } catch (err) {
      setError(describeError(err))
    } finally {
      setBusy(false)
    }
  }

  const ready = !!draft?.name.trim() && who.length > 0 && !busy
  const save = () =>
    run(async () => {
      if (!draft) return
      const body = { name: draft.name.trim(), member_ids: who.map(Number) }
      if (draft.id === null) {
        const made = await familyGroupsApi.create(body)
        setGroups((all) => [...all, made])
      } else {
        const changed = await familyGroupsApi.change(draft.id, body)
        setGroups((all) => all.map((g) => (g.id === changed.id ? changed : g)))
      }
    })
  const remove = (id: number) =>
    run(async () => {
      await familyGroupsApi.remove(id)
      setGroups((all) => all.filter((g) => g.id !== id))
    })

  const chip = (key: string, label: string, on: boolean, pick: string[]) => (
    <button key={key} type="button" className={`plan-day${on ? ' on' : ''}`} aria-pressed={on} disabled={!!draft} onClick={() => onWho(pick)}>
      {label}
    </button>
  )

  return (
    <>
      {loadError && <Notice onRetry={() => setReload((n) => n + 1)}>Your groups didn't load. {loadError}</Notice>}
      {groups.length > 0 && (
        <div className="plan-day-row group-row" role="group" aria-label="Your groups">
          {chip('all', 'Everyone', sameSet(everyone, who), everyone)}
          {groups.map((g) => chip(String(g.id), `${g.name} (${peopleOf(g).length})`, g === active, peopleOf(g)))}
        </div>
      )}
      {children}
      {draft ? (
        <div className="group-edit">
          <label htmlFor={`${ids}-name`}>Group name</label>
          <input
            id={`${ids}-name`}
            className="input"
            value={draft.name}
            maxLength={NAME_MAX}
            placeholder="Mummy's side"
            autoFocus
            onChange={(e) => setDraft({ ...draft, name: e.target.value })}
            onKeyDown={(e) => {
              if (e.key !== 'Enter' || e.nativeEvent.isComposing) return
              e.preventDefault() // Enter here saves the group, not the poll around it
              if (ready) void save()
            }}
          />
          <p className="faint small">
            {who.length === 0 ? 'Pick at least one person above.' : `${who.length} picked above. Tap names to change who is in it.`}
          </p>
          {error && <Notice onClose={() => setError(null)}>{error}</Notice>}
          <div className="btn-row">
            <button type="button" className="btn btn-primary" disabled={!ready} onClick={() => void save()}>
              Save group
            </button>
            <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => open(null)}>
              Cancel
            </button>
            {draft.id !== null && (
              <button
                type="button"
                className="btn btn-danger"
                disabled={busy}
                aria-live="polite"
                onClick={() => (confirming ? void remove(draft.id!) : setConfirming(true))}
              >
                {confirming ? 'Tap again to delete' : 'Delete group'}
              </button>
            )}
          </div>
        </div>
      ) : active ? (
        <button type="button" className="btn-link group-link" onClick={() => open({ id: active.id, name: active.name })}>
          Edit {active.name}
        </button>
      ) : (
        who.length > 0 && (
          <button type="button" className="btn-link group-link" onClick={() => open({ id: null, name: '' })}>
            Save these {who.length === 1 ? '' : `${who.length} `}as a group
          </button>
        )
      )}
    </>
  )
}
