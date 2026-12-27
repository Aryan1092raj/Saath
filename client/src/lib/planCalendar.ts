/** Lays everything planned (weekly calls, family times, birthdays, festivals, Cowork's plan) out by local day. */
import type { Schedule } from './elderApi'
import { dayAt, dayKey, formatTime, type PollSummary } from './familyTimeApi'
import type { PlanItem } from './memoryApi'
import type { Upcoming } from './wishesApi'

export interface Entry {
  kind: 'call' | 'date' | 'plan'
  text: string
  /** For sorting within a day; all-day things come first. */
  at: number
}

export interface Planned {
  schedules: Schedule[]
  times: PollSummary[]
  dates: Upcoming[]
  plan: PlanItem[]
}

export const addDays = (key: string, n: number) => {
  const d = dayAt(key, 12)
  d.setDate(d.getDate() + n)
  return dayKey(d)
}

/** The month's days in whole weeks, Monday first. */
export function monthDays(year: number, month: number): string[] {
  const first = dayKey(new Date(year, month, 1))
  const last = dayKey(new Date(year, month + 1, 0))
  const start = addDays(first, -((dayAt(first).getDay() + 6) % 7))
  const days = [start]
  while (days.at(-1)! < last || days.length % 7) days.push(addDays(days.at(-1)!, 1))
  return days
}

/** What is on each day from `from` to `to`, both included. */
export function entriesByDay(p: Planned, from: string, to: string): Map<string, Entry[]> {
  const out = new Map<string, Entry[]>()
  const add = (day: string, e: Entry) => {
    if (day < from || day > to) return
    const all = out.get(day) ?? []
    // A festival comes once for each person it is for.
    if (!all.some((x) => x.kind === e.kind && x.text === e.text)) out.set(day, [...all, e])
  }
  for (const s of p.schedules) {
    const [h, m] = s.time.split(':').map(Number)
    // A plan repeats on its owner's days, which can be the day before or after here.
    for (let day = addDays(from, -1); day <= addDays(to, 1); day = addDays(day, 1)) {
      const [y, mo, d] = day.split('-').map(Number)
      const weekday = (new Date(Date.UTC(y, mo - 1, d)).getUTCDay() + 6) % 7
      if (!s.weekdays.some((w) => w === weekday)) continue
      const at = new Date(Date.UTC(y, mo - 1, d, h, m) - s.tzOffset * 60_000)
      add(dayKey(at), { kind: 'call', text: `${formatTime(at.toISOString())} · Call with ${s.displayName}`, at: at.getTime() })
    }
  }
  for (const t of p.times) {
    if (!t.chosen_slot) continue
    const at = new Date(t.chosen_slot)
    add(dayKey(at), { kind: 'call', text: `${formatTime(t.chosen_slot)} · ${t.title}`, at: at.getTime() })
  }
  for (const u of p.dates) {
    const text = u.kind === 'personal' ? `${u.displayName}'s ${u.label.toLowerCase()}` : u.label
    add(u.date, { kind: 'date', text: u.approximate ? `${text} (around this day)` : text, at: 0 })
  }
  for (const i of p.plan) add(i.date, { kind: 'plan', text: i.text, at: 1 })
  for (const all of out.values()) all.sort((a, b) => a.at - b.at)
  return out
}
