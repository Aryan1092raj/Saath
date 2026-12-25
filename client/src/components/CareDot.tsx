import { useId } from 'react'
import type { UserCare } from '../lib/careApi'

/** Plain names for the care kinds, for tooltips and labels. */
const KIND_NAME: Record<string, string> = {
  health: 'Health',
  low_mood: 'Low mood',
  follow_up: 'Follow-up',
  safety: 'Safety',
}

export function careKindName(kind: string): string {
  return KIND_NAME[kind] ?? kind.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase())
}

/** "1 care note" / "3 care notes". */
export function careCountText(count: number): string {
  return `${count} care note${count === 1 ? '' : 's'}`
}

export interface PersonCare {
  count: number
  kinds: string[]
}

/** Open care notes keyed by the other person's id, from careApi.forUser. People with none are left out. */
export function carePeople(care: UserCare | null): Map<string, PersonCare> {
  const map = new Map<string, PersonCare>()
  for (const p of care?.byPerson ?? []) {
    if (p.count > 0) map.set(String(p.user.id), { count: p.count, kinds: p.kinds })
  }
  return map
}

/**
 * Small accent dot with a count on a family card: open care notes about this
 * person. A gentle reminder, not an alert. The tooltip lists the kinds; with
 * onOpen it is a button that opens the Care screen.
 */
export function CareDot({
  name,
  count,
  kinds,
  onOpen,
}: {
  name: string
  count: number
  kinds: string[]
  onOpen?: () => void
}) {
  const tipId = useId()
  if (count <= 0) return null
  const label = `${careCountText(count)} about ${name}`
  const kindText = kinds.map(careKindName).join(', ')
  const className = `care-dot${kinds.includes('safety') ? ' has-safety' : ''}`
  const body = (
    <>
      <span className="care-dot-pip" aria-hidden="true" />
      <span className="care-dot-count" aria-hidden="true">
        {count > 9 ? '9+' : count}
      </span>
      <span className="care-dot-tip" role="tooltip" id={tipId}>
        Gentle reminder{kindText ? `: ${kindText}` : ''}
      </span>
    </>
  )
  return onOpen ? (
    <button type="button" className={className} aria-label={label} aria-describedby={tipId} onClick={onOpen}>
      {body}
    </button>
  ) : (
    <span className={className} role="img" aria-label={label} aria-describedby={tipId} tabIndex={0}>
      {body}
    </span>
  )
}

/** Header chip on Home: "3 care notes", opening the Care screen when it can. */
export function CareChip({ count, onOpen }: { count: number; onOpen?: () => void }) {
  if (count <= 0) return null
  const text = careCountText(count)
  const inner = (
    <>
      <span className="care-dot-pip" aria-hidden="true" />
      <span>{text}</span>
    </>
  )
  return onOpen ? (
    <button type="button" className="care-chip" onClick={onOpen} aria-label={`${text}, gentle reminders from your calls`}>
      {inner}
    </button>
  ) : (
    <span className="care-chip" role="status" aria-label={`${text}, gentle reminders from your calls`}>
      {inner}
    </span>
  )
}
