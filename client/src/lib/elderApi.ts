/**
 * Client for the grandparent features: easy mode, weekly call plans, and ringing
 * (see "Easy mode, plans and ringing" in docs/CONTRACT.md). Also the pure time math
 * behind call reminders, so it can be tested with fake clocks.
 */
import { ApiError, api, parseError, type Id, type User } from './api'
import { authInit, noteStatus } from './session'
import { isLangCode } from './languages'
import { easyT } from './easyI18n'

type FetchLike = typeof fetch
let fetcher: FetchLike = (...args) => fetch(...args)

/** Test hook, like setFetcher in api.ts. */
export function setElderFetcher(f: FetchLike): void {
  fetcher = f
}

async function raw(path: string, init: RequestInit = {}): Promise<Response> {
  let res: Response
  try {
    res = await fetcher(`/api${path}`, authInit(init))
  } catch {
    throw new ApiError('network', null, null)
  }
  noteStatus(res.status)
  return res
}

export async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await raw(path, init)
  const text = await res.text().catch(() => '')
  let body: unknown = null
  if (text) {
    try {
      body = JSON.parse(text)
    } catch {
      body = null
    }
  }
  if (!res.ok) throw parseError(res.status, body)
  return body as T
}

export const send = (method: string, data?: unknown): RequestInit =>
  data === undefined
    ? { method }
    : { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) }

/** An .ics file, fetched with the session header (a plain link can't carry it). */
export async function fetchCalendar(path: string): Promise<Blob> {
  const res = await raw(path, { headers: { Accept: 'text/calendar' } })
  if (!res.ok) {
    const text = await res.text().catch(() => '')
    let body: unknown = null
    try {
      body = text ? JSON.parse(text) : null
    } catch {
      body = null
    }
    throw parseError(res.status, body)
  }
  return new Blob([await res.text()], { type: 'text/calendar' })
}

const uid = (id: Id) => encodeURIComponent(String(id))

// ---------- shapes ----------

/** 0 = Monday ... 6 = Sunday (the server's convention). */
export type Weekday = 0 | 1 | 2 | 3 | 4 | 5 | 6

export interface Schedule {
  id: number
  mine: boolean
  withUser: User
  displayName: string
  weekdays: Weekday[]
  /** "19:00", the owner's wall-clock time. */
  time: string
  /** Owner's minutes east of UTC when saved. */
  tzOffset: number
  note: string | null
  nextAt: string | null
  dueNow: boolean
  missed: boolean
  starters: string[]
}

export interface ScheduleList {
  schedules: Schedule[]
  shared: Schedule[]
  next: Schedule | null
}

export type RingStatus = 'ringing' | 'accepted' | 'declined' | 'cancelled' | 'missed'

export interface Ring {
  id: number
  status: RingStatus
  roomCode: string
  caller: User | null
  callee: User | null
  /** The other person, as the viewer calls them. */
  displayName: string
  secondsLeft: number
}

type Obj = Record<string, unknown>
const obj = (v: unknown): Obj => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : {})
const str = (v: unknown): string | null => (typeof v === 'string' ? v : null)
const num = (v: unknown, fallback = 0): number => (typeof v === 'number' && Number.isFinite(v) ? v : fallback)
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])

function userOf(v: unknown): User | null {
  const u = obj(v)
  if ((typeof u.id !== 'number' && typeof u.id !== 'string') || typeof u.name !== 'string') return null
  return {
    id: u.id,
    name: u.name,
    language: isLangCode(u.language) ? u.language : 'en-IN',
    voice_id: str(u.voice_id),
  }
}

export function normaliseSchedule(v: unknown): Schedule | null {
  const s = obj(v)
  const withUser = userOf(s.with_user)
  if (typeof s.id !== 'number' || !withUser || typeof s.time !== 'string') return null
  const weekdays = (Array.isArray(s.weekdays) ? s.weekdays : [])
    .filter((d): d is Weekday => Number.isInteger(d) && (d as number) >= 0 && (d as number) <= 6)
  return {
    id: s.id,
    mine: s.mine !== false,
    withUser,
    displayName: str(s.display_name) || withUser.name,
    weekdays,
    time: s.time,
    tzOffset: num(s.tz_offset),
    note: str(s.note),
    nextAt: str(s.next_at),
    dueNow: s.due_now === true,
    missed: s.missed === true,
    starters: strings(s.starters),
  }
}

export function normaliseSchedules(v: unknown): ScheduleList {
  const r = obj(v)
  const list = (x: unknown) => (Array.isArray(x) ? x.map(normaliseSchedule).filter((s): s is Schedule => !!s) : [])
  return { schedules: list(r.schedules), shared: list(r.shared), next: normaliseSchedule(r.next) }
}

const RING_STATUSES: RingStatus[] = ['ringing', 'accepted', 'declined', 'cancelled', 'missed']

export function normaliseRing(v: unknown): Ring | null {
  const r = obj(v)
  const status = RING_STATUSES.find((s) => s === r.status)
  if (typeof r.id !== 'number' || !status || typeof r.room_code !== 'string') return null
  const caller = userOf(r.caller)
  return {
    id: r.id,
    status,
    roomCode: r.room_code,
    caller,
    callee: userOf(r.callee),
    displayName: str(r.display_name) || caller?.name || '',
    secondsLeft: Math.max(0, num(r.seconds_left)),
  }
}

export interface ScheduleInput {
  withUserId: Id
  weekdays: Weekday[]
  time: string
  tzOffset: number
  note?: string | null
}

// ---------- endpoints ----------

export const elderApi = {
  /** Turn easy mode on or off for yourself. */
  setEasyMode: async (userId: Id, on: boolean) => {
    const out = await request<Obj>(`/users/${uid(userId)}`, send('PATCH', { easy_mode: on }))
    return out.easy_mode === true
  },

  schedules: async (userId: Id) => normaliseSchedules(await request<unknown>(`/users/${uid(userId)}/schedules`)),

  createSchedule: async (userId: Id, s: ScheduleInput) => {
    const out = normaliseSchedule(
      await request<unknown>(
        `/users/${uid(userId)}/schedules`,
        send('POST', { with_user_id: s.withUserId, weekdays: s.weekdays, time: s.time, tz_offset: s.tzOffset, note: s.note ?? null }),
      ),
    )
    if (!out) throw new ApiError('unknown', null, null)
    return out
  },

  updateSchedule: async (userId: Id, id: number, patch: Partial<Omit<ScheduleInput, 'withUserId'>>) => {
    const body: Obj = {}
    if (patch.weekdays) body.weekdays = patch.weekdays
    if (patch.time) body.time = patch.time
    if (patch.tzOffset !== undefined) body.tz_offset = patch.tzOffset
    if (patch.note !== undefined) body.note = patch.note
    const out = normaliseSchedule(await request<unknown>(`/users/${uid(userId)}/schedules/${id}`, send('PATCH', body)))
    if (!out) throw new ApiError('unknown', null, null)
    return out
  },

  deleteSchedule: (userId: Id, id: number) => request<{ deleted: boolean }>(`/users/${uid(userId)}/schedules/${id}`, send('DELETE')),

  /** The .ics file for a plan. */
  calendarFile: (userId: Id, id: number) => fetchCalendar(`/users/${uid(userId)}/schedules/${id}/calendar.ics`),

  /** Ring someone for a room you just opened. */
  ring: async (toUserId: Id, roomCode: string) => {
    const out = normaliseRing(await request<unknown>('/rings', send('POST', { to_user_id: toUserId, room_code: roomCode })))
    if (!out) throw new ApiError('unknown', null, null)
    return out
  },

  incoming: async (userId: Id) => {
    const r = obj(await request<unknown>(`/users/${uid(userId)}/rings`))
    const rings = Array.isArray(r.rings) ? r.rings.map(normaliseRing).filter((x): x is Ring => !!x) : []
    return rings.filter((x) => x.status === 'ringing')
  },

  ringStatus: async (id: number) => normaliseRing(await request<unknown>(`/rings/${id}`)),
  accept: async (id: number) => normaliseRing(await request<unknown>(`/rings/${id}/accept`, send('POST'))),
  decline: async (id: number) => normaliseRing(await request<unknown>(`/rings/${id}/decline`, send('POST'))),
  cancel: async (id: number) => normaliseRing(await request<unknown>(`/rings/${id}/cancel`, send('POST'))),
}

/**
 * One tap "Call Nani": open a room, then make Nani's app ring. If the ring can't be
 * sent (she was never called before, say) the room is still there to share by code.
 */
export async function callAndRing(hostId: Id, toUserId: Id): Promise<{ code: string; ring: Ring | null; ringError: unknown }> {
  const { code } = await api.createRoom(hostId)
  try {
    return { code, ring: await elderApi.ring(toUserId, code), ringError: null }
  } catch (err) {
    return { code, ring: null, ringError: err }
  }
}

/** Save a calendar file the browser can open with the system calendar. */
export function saveFile(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

// ---------- easy mode, remembered per device so the first paint is right ----------

const EASY_PREFIX = 'saath.easy.'

function safeStorage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

export function loadEasy(userId: Id | null | undefined): boolean {
  return userId != null && safeStorage()?.getItem(EASY_PREFIX + String(userId)) === '1'
}

export function saveEasy(userId: Id, on: boolean): void {
  try {
    if (on) safeStorage()?.setItem(EASY_PREFIX + String(userId), '1')
    else safeStorage()?.removeItem(EASY_PREFIX + String(userId))
  } catch {
    /* storage blocked: the server copy still applies on the next start */
  }
}

/**
 * Puts `data-easy="1"` on <html> (big text, no pointer effects) or takes it off. Also
 * sets the call screen's big "Hold to talk" label in the person's language as a CSS
 * variable, so easy.css can show it without touching the call screen's markup.
 */
export function applyEasy(on: boolean, lang?: string | null): void {
  if (typeof document === 'undefined') return
  const html = document.documentElement
  if (on) {
    html.setAttribute('data-easy', '1')
    html.style.setProperty('--easy-hold', JSON.stringify(easyT(lang, 'holdToTalk')))
  } else {
    html.removeAttribute('data-easy')
    html.style.removeProperty('--easy-hold')
  }
}

// ---------- reminder time math (pure) ----------

export const REMINDER_WINDOW_MS = 5 * 60_000
const DAY_MS = 86_400_000
const MINUTE_MS = 60_000

/** "19:00" -> minutes after midnight, or null. */
export function parseClock(time: string): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(time.trim())
  if (!m) return null
  const h = Number(m[1])
  const min = Number(m[2])
  return h <= 23 && min <= 59 ? h * 60 + min : null
}

/**
 * Every scheduled moment (ms since epoch) within a day either side of `nowMs`.
 * Works at the owner's fixed offset, like the server: local midnight of a day is
 * `floor((utc + offset) / day) * day - offset`.
 */
export function occurrencesNear(s: Pick<Schedule, 'weekdays' | 'time' | 'tzOffset'>, nowMs: number): number[] {
  const minutes = parseClock(s.time)
  if (minutes === null || s.weekdays.length === 0) return []
  const offsetMs = s.tzOffset * MINUTE_MS
  const localDay = Math.floor((nowMs + offsetMs) / DAY_MS)
  const out: number[] = []
  for (let d = localDay - 1; d <= localDay + 1; d++) {
    // 1 Jan 1970 was a Thursday (3 in Monday-first counting).
    const weekday = (((d + 3) % 7) + 7) % 7
    if (s.weekdays.includes(weekday as Weekday)) out.push(d * DAY_MS - offsetMs + minutes * MINUTE_MS)
  }
  return out
}

export interface DueReminder {
  schedule: Schedule
  /** The scheduled moment this reminder is for (ms). */
  at: number
  /** Stable key for "already shown / dismissed". */
  key: string
}

/** The plan whose time is within five minutes of now, if any (the closest one wins). */
export function dueReminder(list: Schedule[], nowMs: number): DueReminder | null {
  let best: DueReminder | null = null
  let bestGap = Infinity
  for (const s of list) {
    for (const at of occurrencesNear(s, nowMs)) {
      const gap = Math.abs(nowMs - at)
      if (gap <= REMINDER_WINDOW_MS && gap < bestGap) {
        best = { schedule: s, at, key: `${s.id}@${at}` }
        bestGap = gap
      }
    }
  }
  return best
}

const DISMISSED_KEY = 'saath.reminders.done'

export function reminderDone(key: string): boolean {
  try {
    const list = JSON.parse(safeStorage()?.getItem(DISMISSED_KEY) ?? '[]') as unknown
    return Array.isArray(list) && list.includes(key)
  } catch {
    return false
  }
}

export function markReminderDone(key: string): void {
  try {
    const s = safeStorage()
    if (!s) return
    const list = JSON.parse(s.getItem(DISMISSED_KEY) ?? '[]') as unknown
    const keep = (Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string') : []).slice(-30)
    if (!keep.includes(key)) keep.push(key)
    s.setItem(DISMISSED_KEY, JSON.stringify(keep))
  } catch {
    /* storage blocked: the card may show again this window, which is harmless */
  }
}

// ---------- formatting ----------

const DAY_SHORT = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
const DAY_LONG = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']

export function dayName(d: number, long = true): string {
  return (long ? DAY_LONG : DAY_SHORT)[d] ?? ''
}

/** "Sunday 7 pm" for the next occurrence, in this browser's own time zone. */
export function formatNext(iso: string | null, nowMs: number = Date.now()): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const time = d.toLocaleTimeString(undefined, { hour: 'numeric', minute: d.getMinutes() ? '2-digit' : undefined })
  const today = new Date(nowMs)
  const sameDay = d.toDateString() === today.toDateString()
  const tomorrow = new Date(nowMs + DAY_MS).toDateString() === d.toDateString()
  const day = sameDay ? 'Today' : tomorrow ? 'Tomorrow' : DAY_LONG[(d.getDay() + 6) % 7]
  return `${day} ${time}`
}

/** "Sun, Wed" or "Every day". */
export function formatDays(days: Weekday[]): string {
  if (days.length === 7) return 'Every day'
  return [...days].sort((a, b) => a - b).map((d) => DAY_SHORT[d]).join(', ')
}
