/**
 * Client for voice wishes (festivals, birthdays, "just because") and family dates.
 * See "Voice wishes" in docs/CONTRACT.md. Shapes are normalised, so an odd field
 * never breaks a screen.
 */
import { ApiError, parseError, type Id, type User } from './api'
import { authInit, noteStatus } from './session'
import { normaliseUser, tzMinutes } from './familyApi'

// ---------- request plumbing (shared with memoryBookApi) ----------

type FetchLike = typeof fetch
let fetcher: FetchLike = (...args) => fetch(...args)

/** Test hook, like setFetcher in api.ts. Also used by the memory book client. */
export function setWishesFetcher(f: FetchLike): void {
  fetcher = f
}

export async function wishRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  let res: Response
  try {
    res = await fetcher(`/api${path}`, authInit(init))
  } catch {
    throw new ApiError('network', null, null)
  }
  noteStatus(res.status)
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

export const jsonBody = (method: string, data: unknown): RequestInit => ({
  method,
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(data),
})

type Obj = Record<string, unknown>
export const obj = (v: unknown): Obj => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : {})
export const str = (v: unknown): string | null => (typeof v === 'string' ? v : null)
export const num = (v: unknown, fallback = 0): number => (typeof v === 'number' && Number.isFinite(v) ? v : fallback)
/** Only our own server paths are ever used as audio or image sources. */
export const apiPath = (v: unknown): string | null => (typeof v === 'string' && v.startsWith('/api/') ? v : null)
export const enc = (v: Id | string) => encodeURIComponent(String(v))

// ---------- occasions ----------

export type OccasionId =
  | 'new_year'
  | 'diwali'
  | 'eid'
  | 'christmas'
  | 'pongal'
  | 'onam'
  | 'bihu'
  | 'lohri'
  | 'durga_puja'
  | 'birthday'
  | 'anniversary'
  | 'just_because'

export type WishStyle = 'classic-colloquial' | 'formal' | 'modern-colloquial'

export interface Occasion {
  id: OccasionId | string
  label: string
  kind: 'festival' | 'personal'
  dates: string[]
  approximate: boolean
  greeting: string
}

/** Used until the server's list arrives, and if it can't be reached. Same order as the server. */
export const DEFAULT_OCCASIONS: Occasion[] = [
  { id: 'new_year', label: 'New Year', kind: 'festival', dates: ['01-01'], approximate: false, greeting: 'Happy New Year' },
  { id: 'diwali', label: 'Diwali', kind: 'festival', dates: [], approximate: true, greeting: 'Happy Diwali' },
  { id: 'eid', label: 'Eid', kind: 'festival', dates: [], approximate: true, greeting: 'Eid Mubarak' },
  { id: 'christmas', label: 'Christmas', kind: 'festival', dates: ['12-25'], approximate: false, greeting: 'Merry Christmas' },
  { id: 'pongal', label: 'Pongal', kind: 'festival', dates: ['01-14'], approximate: true, greeting: 'Happy Pongal' },
  { id: 'onam', label: 'Onam', kind: 'festival', dates: [], approximate: true, greeting: 'Happy Onam' },
  { id: 'bihu', label: 'Bihu', kind: 'festival', dates: ['01-15', '04-14'], approximate: true, greeting: 'Happy Bihu' },
  { id: 'lohri', label: 'Lohri', kind: 'festival', dates: ['01-13'], approximate: true, greeting: 'Happy Lohri' },
  { id: 'durga_puja', label: 'Durga Puja', kind: 'festival', dates: [], approximate: true, greeting: 'Shubho Bijoya' },
  { id: 'birthday', label: 'Birthday', kind: 'personal', dates: [], approximate: false, greeting: 'Happy birthday' },
  { id: 'anniversary', label: 'Anniversary', kind: 'personal', dates: [], approximate: false, greeting: 'Happy anniversary' },
  { id: 'just_because', label: 'Just because', kind: 'personal', dates: [], approximate: false, greeting: 'Thinking of you' },
]

export const STYLE_LABELS: Record<WishStyle, { label: string; hint: string }> = {
  'classic-colloquial': { label: 'Everyday', hint: 'Warm, the way family talks' },
  formal: { label: 'Respectful', hint: 'Polite and proper' },
  'modern-colloquial': { label: 'Casual', hint: 'Relaxed, a little English mixed in' },
}

export function normaliseOccasion(raw: unknown): Occasion | null {
  const r = obj(raw)
  if (typeof r.id !== 'string' || typeof r.label !== 'string') return null
  return {
    id: r.id,
    label: r.label,
    kind: r.kind === 'festival' ? 'festival' : 'personal',
    dates: Array.isArray(r.dates) ? r.dates.filter((d): d is string => typeof d === 'string') : [],
    approximate: r.approximate === true,
    greeting: str(r.greeting) ?? r.label,
  }
}

export function occasionLabel(id: string, list: Occasion[] = DEFAULT_OCCASIONS): string {
  return list.find((o) => o.id === id)?.label ?? id.replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase())
}

// ---------- wishes ----------

export interface Wish {
  id: number
  status: 'draft' | 'sent'
  occasion: string
  occasionLabel: string
  sender: User | null
  recipient: User | null
  senderId: Id
  recipientId: Id
  personalNote: string
  style: WishStyle
  sourceLanguage: string
  targetLanguage: string
  cardLine: string
  cardLineTranslation: string
  text: string
  translation: string
  translator: 'mayura' | 'sarvam-translate' | 'none' | string
  fallback: boolean
  memoriesUsed: number
  voice: string | null
  audioUrl: string | null
  createdAt: string | null
  sentAt: string | null
  unread: boolean
}

export interface WishBox {
  inbox: Wish[]
  sent: Wish[]
  drafts: Wish[]
  unread: number
}

const STYLES: WishStyle[] = ['classic-colloquial', 'formal', 'modern-colloquial']

export function normaliseWish(raw: unknown): Wish | null {
  const r = obj(raw)
  if (typeof r.id !== 'number' || typeof r.text !== 'string' || typeof r.translation !== 'string') return null
  const occasion = str(r.occasion) ?? 'just_because'
  const cardLine = str(r.card_line) ?? ''
  return {
    id: r.id,
    status: r.status === 'sent' ? 'sent' : 'draft',
    occasion,
    occasionLabel: str(r.occasion_label) ?? occasionLabel(occasion),
    sender: normaliseUser(r.sender),
    recipient: normaliseUser(r.recipient),
    senderId: (r.sender_id as Id) ?? '',
    recipientId: (r.recipient_id as Id) ?? '',
    personalNote: str(r.personal_note) ?? '',
    style: STYLES.includes(r.style as WishStyle) ? (r.style as WishStyle) : 'classic-colloquial',
    sourceLanguage: str(r.source_language) ?? '',
    targetLanguage: str(r.target_language) ?? '',
    cardLine,
    cardLineTranslation: str(r.card_line_translation) ?? cardLine,
    text: r.text,
    translation: r.translation,
    translator: str(r.translator) ?? 'none',
    fallback: r.fallback === true,
    memoriesUsed: num(r.memories_used),
    voice: str(r.voice),
    audioUrl: apiPath(r.audio_url),
    createdAt: str(r.created_at),
    sentAt: str(r.sent_at),
    unread: r.unread === true,
  }
}

const wishesOf = (v: unknown): Wish[] =>
  Array.isArray(v) ? v.map(normaliseWish).filter((w): w is Wish => w !== null) : []

export function normaliseWishBox(raw: unknown): WishBox {
  const r = obj(raw)
  const inbox = wishesOf(r.inbox)
  return {
    inbox,
    sent: wishesOf(r.sent),
    drafts: wishesOf(r.drafts),
    unread: num(r.unread, inbox.filter((w) => w.unread).length),
  }
}

function mustWish(v: unknown): Wish {
  const w = normaliseWish(v)
  if (!w) throw new ApiError('unknown', 'The server sent back something unexpected.', null)
  return w
}

// ---------- dates and upcoming ----------

export interface YearlyDate {
  month: number
  day: number
  year: number | null
  /** "1948-01-05" or "01-05", the form the server takes back. */
  value: string
}

export interface FamilyDates {
  user: User
  displayName: string
  birthday: YearlyDate | null
  anniversary: YearlyDate | null
}

export interface Upcoming {
  occasion: string
  label: string
  kind: 'festival' | 'personal'
  date: string
  daysUntil: number
  approximate: boolean
  user: User
  displayName: string
  turning: number | null
  years: number | null
  wished: boolean
}

export function normaliseDate(raw: unknown): YearlyDate | null {
  const r = obj(raw)
  const month = num(r.month, NaN)
  const day = num(r.day, NaN)
  if (!(month >= 1 && month <= 12 && day >= 1 && day <= 31)) return null
  const year = typeof r.year === 'number' ? r.year : null
  const mmdd = `${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
  return { month, day, year, value: str(r.value) ?? (year ? `${year}-${mmdd}` : mmdd) }
}

export function normaliseFamilyDates(raw: unknown): FamilyDates | null {
  const r = obj(raw)
  const user = normaliseUser(r.user)
  if (!user) return null
  return {
    user,
    displayName: str(r.display_name) ?? user.name,
    birthday: normaliseDate(r.birthday),
    anniversary: normaliseDate(r.anniversary),
  }
}

export function normaliseUpcoming(raw: unknown): Upcoming | null {
  const r = obj(raw)
  const user = normaliseUser(r.user)
  if (!user || typeof r.occasion !== 'string' || typeof r.date !== 'string') return null
  return {
    occasion: r.occasion,
    label: str(r.label) ?? occasionLabel(r.occasion),
    kind: r.kind === 'festival' ? 'festival' : 'personal',
    date: r.date,
    daysUntil: Math.max(0, num(r.days_until)),
    approximate: r.approximate === true,
    user,
    displayName: str(r.display_name) ?? user.name,
    turning: typeof r.turning === 'number' ? r.turning : null,
    years: typeof r.years === 'number' ? r.years : null,
    wished: r.wished === true,
  }
}

/** "today", "tomorrow", "in 5 days". */
export function whenText(days: number): string {
  if (days <= 0) return 'today'
  if (days === 1) return 'tomorrow'
  return `in ${days} days`
}

/** "Nani's birthday in 5 days", "Pongal in 22 days". */
export function upcomingText(u: Upcoming): string {
  const when = whenText(u.daysUntil)
  if (u.kind === 'personal') {
    const extra = u.turning ? ` (turning ${u.turning})` : u.years ? ` (${u.years} years)` : ''
    return `${u.displayName}'s ${u.label.toLowerCase()} ${when}${extra}`
  }
  return `${u.label} ${when}${u.approximate ? ' (around then)' : ''}`
}

export interface UpcomingRow {
  key: string
  occasion: string
  kind: 'festival' | 'personal'
  daysUntil: number
  /** "Nani's birthday in 5 days" or "Christmas in 2 days". */
  text: string
  /** Everyone it's for; a festival row covers several people. */
  names: string[]
  /** Who "Send a wish" starts with: the first person not yet wished. */
  target: Upcoming
  wished: boolean
}

/** One row per birthday or anniversary, and one per festival with everyone it's for. Keeps the server's order. */
export function groupUpcoming(list: Upcoming[]): UpcomingRow[] {
  const rows: UpcomingRow[] = []
  const festivals = new Map<string, UpcomingRow>()
  for (const u of list) {
    if (u.kind === 'personal') {
      rows.push({ key: `${u.occasion}-${u.user.id}`, occasion: u.occasion, kind: 'personal', daysUntil: u.daysUntil, text: upcomingText(u), names: [u.displayName], target: u, wished: u.wished })
      continue
    }
    const key = `${u.occasion}-${u.date}`
    const row = festivals.get(key)
    if (!row) {
      const fresh: UpcomingRow = { key, occasion: u.occasion, kind: 'festival', daysUntil: u.daysUntil, text: upcomingText(u), names: [u.displayName], target: u, wished: u.wished }
      festivals.set(key, fresh)
      rows.push(fresh)
    } else {
      row.names.push(u.displayName)
      if (row.wished && !u.wished) row.target = u
      row.wished = row.wished && u.wished
    }
  }
  return rows
}

/** Checks a date typed in the form: "YYYY-MM-DD" or "MM-DD", a real calendar day. */
export function validDateValue(v: string): boolean {
  const m = /^(?:(\d{4})-)?(\d{2})-(\d{2})$/.exec(v.trim())
  if (!m) return false
  const year = m[1] ? Number(m[1]) : 2000
  const month = Number(m[2])
  const day = Number(m[3])
  if (m[1] && (year < 1900 || year > 2100)) return false
  const d = new Date(Date.UTC(year, month - 1, day))
  return d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day
}

// ---------- endpoints ----------

export interface DraftRequest {
  senderId: Id
  recipientId: Id
  occasion: string
  note?: string
  style?: WishStyle
}

export interface WishEditRequest {
  text?: string
  translation?: string
  cardLine?: string
  style?: WishStyle
}

export const wishesApi = {
  occasions: async () => {
    const r = obj(await wishRequest<unknown>('/wishes/occasions'))
    const list = Array.isArray(r.occasions) ? r.occasions.map(normaliseOccasion).filter((o): o is Occasion => o !== null) : []
    return list.length ? list : DEFAULT_OCCASIONS
  },
  draft: async (req: DraftRequest) =>
    mustWish(
      await wishRequest<unknown>(
        '/wishes',
        jsonBody('POST', {
          sender_id: req.senderId,
          recipient_id: req.recipientId,
          occasion: req.occasion,
          note: (req.note ?? '').trim(),
          style: req.style ?? 'classic-colloquial',
          tz: tzMinutes(),
        }),
      ),
    ),
  list: async (userId: Id) => normaliseWishBox(await wishRequest<unknown>(`/users/${enc(userId)}/wishes`)),
  get: async (wishId: number, userId: Id) => mustWish(await wishRequest<unknown>(`/wishes/${enc(wishId)}?user_id=${enc(userId)}`)),
  edit: async (wishId: number, userId: Id, edit: WishEditRequest) => {
    const body: Record<string, unknown> = { user_id: userId }
    if (edit.text !== undefined) body.text = edit.text
    if (edit.translation !== undefined) body.translation = edit.translation
    if (edit.cardLine !== undefined) body.card_line = edit.cardLine
    if (edit.style !== undefined) body.style = edit.style
    return mustWish(await wishRequest<unknown>(`/wishes/${enc(wishId)}`, jsonBody('PATCH', body)))
  },
  regenerate: async (wishId: number, userId: Id, note?: string) =>
    mustWish(
      await wishRequest<unknown>(
        `/wishes/${enc(wishId)}/regenerate`,
        jsonBody('POST', { user_id: userId, tz: tzMinutes(), ...(note !== undefined ? { note } : {}) }),
      ),
    ),
  remove: async (wishId: number, userId: Id) => {
    await wishRequest<unknown>(`/wishes/${enc(wishId)}?user_id=${enc(userId)}`, { method: 'DELETE' })
  },
  speak: async (wishId: number, userId: Id) => {
    const r = obj(await wishRequest<unknown>(`/wishes/${enc(wishId)}/speak`, jsonBody('POST', { user_id: userId })))
    const url = apiPath(r.audio_url)
    if (!url) throw new ApiError('unknown', 'The audio is not ready.', null)
    return { audioUrl: url, voice: str(r.voice), cached: r.cached === true }
  },
  send: async (wishId: number, userId: Id) =>
    mustWish(await wishRequest<unknown>(`/wishes/${enc(wishId)}/send`, jsonBody('POST', { user_id: userId }))),
  markRead: async (wishId: number, userId: Id) =>
    mustWish(await wishRequest<unknown>(`/wishes/${enc(wishId)}/read`, jsonBody('POST', { user_id: userId }))),

  upcoming: async (userId: Id, days?: number) => {
    const q = `tz=${tzMinutes()}${days ? `&days=${days}` : ''}`
    const r = obj(await wishRequest<unknown>(`/users/${enc(userId)}/occasions/upcoming?${q}`))
    return Array.isArray(r.upcoming) ? r.upcoming.map(normaliseUpcoming).filter((u): u is Upcoming => u !== null) : []
  },
  familyDates: async (userId: Id) => {
    const r = obj(await wishRequest<unknown>(`/users/${enc(userId)}/family-dates?tz=${tzMinutes()}`))
    return Array.isArray(r.dates) ? r.dates.map(normaliseFamilyDates).filter((d): d is FamilyDates => d !== null) : []
  },
  /** Leave a field undefined to keep it; pass null (or "") to clear it. */
  setDates: async (userId: Id, otherId: Id, dates: { birthday?: string | null; anniversary?: string | null }) => {
    const body: Record<string, string | null> = {}
    if (dates.birthday !== undefined) body.birthday = dates.birthday?.trim() || null
    if (dates.anniversary !== undefined) body.anniversary = dates.anniversary?.trim() || null
    const r = obj(await wishRequest<unknown>(`/users/${enc(userId)}/family/${enc(otherId)}/dates`, jsonBody('PUT', body)))
    return { birthday: normaliseDate(r.birthday), anniversary: normaliseDate(r.anniversary) }
  },
}
