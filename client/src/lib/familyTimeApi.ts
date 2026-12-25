/**
 * Client for "Find a time" (see "Find a time" in docs/CONTRACT.md), and the pure maths
 * that lays UTC slots out as days and times in the viewer's own zone.
 */
import type { Id } from './api'
import { fetchCalendar, request, send } from './elderApi'

export interface BestSlot {
  slot: string
  count: number
  total: number
  everyone: boolean
}

export interface PollSummary {
  id: number
  title: string
  mine: boolean
  members: { id: number; display_name: string; answered: boolean }[]
  best: BestSlot[]
  chosen_slot: string | null
}

export interface Poll extends PollSummary {
  /** Every half hour of the poll, as UTC ISO strings in order. */
  slots: string[]
  /** Who is free, by slot. A slot nobody marked is missing. */
  free: Record<string, number[]>
  my_slots: string[]
}

export interface PollInput {
  title: string
  dates: string[]
  start_hour: number
  end_hour: number
  tz_offset: number
  /** IANA name, so every day of the poll gets the right offset when clocks change. */
  timezone: string
  member_ids: Id[]
}

export const familyTimeApi = {
  list: async () => (await request<{ polls: PollSummary[] }>('/family-times')).polls,
  get: (id: number) => request<Poll>(`/family-times/${id}`),
  create: (poll: PollInput) => request<Poll>('/family-times', send('POST', poll)),
  saveSlots: (id: number, slots: string[]) => request<Poll>(`/family-times/${id}/slots`, send('PUT', { slots })),
  choose: (id: number, slot: string) => request<Poll>(`/family-times/${id}/choose`, send('POST', { slot })),
  remove: (id: number) => request<{ deleted: boolean }>(`/family-times/${id}`, send('DELETE')),
  calendarFile: (id: number) => fetchCalendar(`/family-times/${id}/calendar.ics`),
}

export interface FamilyGroup {
  id: number
  name: string
  member_ids: number[]
}

type GroupInput = Omit<FamilyGroup, 'id'>

export const familyGroupsApi = {
  list: async () => (await request<{ groups: FamilyGroup[] }>('/family-groups')).groups,
  create: (group: GroupInput) => request<FamilyGroup>('/family-groups', send('POST', group)),
  change: (id: number, group: GroupInput) => request<FamilyGroup>(`/family-groups/${id}`, send('PUT', group)),
  remove: (id: number) => request<{ deleted: boolean }>(`/family-groups/${id}`, send('DELETE')),
}

/** A local calendar day as YYYY-MM-DD. toISOString would give the UTC day. */
export function dayKey(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/** Local midnight-based Date for a YYYY-MM-DD key. */
export function dayAt(key: string, hour = 0): Date {
  const [y, m, d] = key.split('-').map(Number)
  return new Date(y, m - 1, d, hour)
}

/** Minutes east of UTC on that day, which can differ from today's when clocks change. */
export const offsetOn = (key: string, hour: number) => -dayAt(key, hour).getTimezoneOffset()

export const formatDay = (slot: string, timeZone?: string) =>
  new Date(slot).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', timeZone })

export const formatTime = (slot: string, timeZone?: string) =>
  new Date(slot).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', timeZone })

export const formatSlot = (slot: string, timeZone?: string) => `${formatDay(slot, timeZone)}, ${formatTime(slot, timeZone)}`

export interface SlotGrid {
  /** One column per local day; `sample` is any slot on it, for its heading. */
  days: { key: string; sample: string }[]
  /** One row per local time; `gap` marks a jump of more than half an hour from the row above. */
  times: { key: string; sample: string; gap: boolean }[]
  /** slots[row][column]; null where the poll has no slot at that local day and time. */
  slots: (string | null)[][]
}

/** Lays the slots out in a time zone. One day for the creator can cover two days for someone far away. */
export function layoutSlots(slots: string[], timeZone?: string): SlotGrid {
  const format = new Intl.DateTimeFormat('en-GB', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  })
  const days = new Map<string, string>()
  const times = new Map<string, string>()
  const at = new Map<string, string>()
  for (const slot of slots) {
    const p = Object.fromEntries(format.formatToParts(new Date(slot)).map((x) => [x.type, x.value]))
    const day = `${p.year}-${p.month}-${p.day}`
    let time = `${p.hour}:${p.minute}`
    // When clocks go back, an hour happens twice on the same day: the second one gets its own row.
    if (at.has(`${day} ${time}`)) time += ' again'
    if (!days.has(day)) days.set(day, slot)
    if (!times.has(time)) times.set(time, slot)
    at.set(`${day} ${time}`, slot)
  }
  // "01:30" comes before "01:00 again": a repeated hour follows the whole first one.
  const order = (key: string) => key.replace(/^(\d\d):(\d\d) again$/, '$1~$2')
  const sorted = (m: Map<string, string>) => [...m].sort(([a], [b]) => (order(a) < order(b) ? -1 : 1)).map(([key, sample]) => ({ key, sample }))
  const cols = sorted(days)
  const minutes = (key: string) => Number(key.slice(0, 2)) * 60 + Number(key.slice(3, 5))
  const rows = sorted(times).map((t, i, all) => ({ ...t, gap: i > 0 && minutes(t.key) - minutes(all[i - 1].key) > 30 }))
  return { days: cols, times: rows, slots: rows.map((t) => cols.map((d) => at.get(`${d.key} ${t.key}`) ?? null)) }
}

/** "Everyone is free" or "4 of 5 are free". */
export const freeLabel = (count: number, total: number) =>
  count === total ? 'Everyone is free' : `${count} of ${total} ${count === 1 ? 'is' : 'are'} free`
