/**
 * Client for the family memory book: a month-by-month timeline of everything shared,
 * and the cached "This month with Nani" recap. See "Memory book" in docs/CONTRACT.md.
 * Uses the same request plumbing (and test hook) as wishesApi.
 */
import { ApiError, type Id, type User } from './api'
import { normaliseUser, tzMinutes } from './familyApi'
import { apiPath, enc, jsonBody, num, obj, str, wishRequest } from './wishesApi'

export type BookKind = 'call' | 'note' | 'letter' | 'photo' | 'wish' | 'care'
export const BOOK_KINDS: BookKind[] = ['call', 'note', 'letter', 'photo', 'wish', 'care']

export const KIND_LABELS: Record<BookKind, [string, string]> = {
  call: ['call', 'calls'],
  note: ['voice note', 'voice notes'],
  letter: ['letter', 'letters'],
  photo: ['photo', 'photos'],
  wish: ['wish', 'wishes'],
  care: ['follow-up', 'follow-ups'],
}

export interface BookItem {
  id: string
  kind: BookKind
  at: string
  month: string
  withId: Id | null
  with: User | null
  displayName: string | null
  title: string
  text: string
  language: string
  direction: 'sent' | 'received' | null
  audioUrl: string | null
  imageUrl: string | null
  /** Call: next-time questions. Wish: occasion and card line. Care: label. */
  followUps: string[]
  occasion: string | null
  cardLine: string | null
  label: string | null
}

export interface MonthRecap {
  month: string
  label: string
  withId: Id | null
  language: string
  text: string
  textEn: string
  fallback: boolean
  cached: boolean
  stale: boolean
  audioUrl: string | null
}

export interface BookMonth {
  month: string
  label: string
  counts: Record<BookKind, number>
  items: BookItem[]
  recap: MonthRecap | null
}

export interface BookPerson {
  user: User
  displayName: string
  count: number
}

export interface MemoryBook {
  total: number
  people: BookPerson[]
  availableMonths: string[]
  months: BookMonth[]
}

const isKind = (v: unknown): v is BookKind => typeof v === 'string' && (BOOK_KINDS as string[]).includes(v)

export function normaliseItem(raw: unknown): BookItem | null {
  const r = obj(raw)
  if (typeof r.id !== 'string' || !isKind(r.kind) || typeof r.at !== 'string') return null
  const meta = obj(r.meta)
  const direction = meta.direction === 'sent' || meta.direction === 'received' ? meta.direction : null
  return {
    id: r.id,
    kind: r.kind,
    at: r.at,
    month: str(r.month) ?? r.at.slice(0, 7),
    withId: (r.with_id as Id) ?? null,
    with: normaliseUser(r.with),
    displayName: str(r.display_name),
    title: str(r.title) ?? '',
    text: str(r.text) ?? '',
    language: str(r.language) ?? '',
    direction,
    audioUrl: apiPath(meta.audio_url),
    imageUrl: apiPath(meta.image_url),
    followUps: Array.isArray(meta.follow_ups) ? meta.follow_ups.filter((f): f is string => typeof f === 'string') : [],
    occasion: str(meta.occasion),
    cardLine: str(meta.card_line),
    label: str(meta.label) ?? str(meta.occasion_label),
  }
}

export function normaliseRecap(raw: unknown): MonthRecap | null {
  const r = obj(raw)
  if (typeof r.month !== 'string' || typeof r.text !== 'string' || !r.text.trim()) return null
  return {
    month: r.month,
    label: str(r.label) ?? r.month,
    withId: (r.with_id as Id) ?? null,
    language: str(r.language) ?? '',
    text: r.text,
    textEn: str(r.text_en) ?? r.text,
    fallback: r.fallback === true,
    cached: r.cached === true,
    stale: r.stale === true,
    audioUrl: apiPath(r.audio_url),
  }
}

function emptyCounts(): Record<BookKind, number> {
  return { call: 0, note: 0, letter: 0, photo: 0, wish: 0, care: 0 }
}

export function normaliseBook(raw: unknown): MemoryBook {
  const r = obj(raw)
  const months = Array.isArray(r.months)
    ? r.months
        .map((m) => {
          const o = obj(m)
          if (typeof o.month !== 'string') return null
          const items = Array.isArray(o.items) ? o.items.map(normaliseItem).filter((i): i is BookItem => i !== null) : []
          const counts = emptyCounts()
          const c = obj(o.counts)
          for (const k of BOOK_KINDS) counts[k] = num(c[k], items.filter((i) => i.kind === k).length)
          return { month: o.month, label: str(o.label) ?? o.month, counts, items, recap: normaliseRecap(o.recap) }
        })
        .filter((m): m is BookMonth => m !== null)
    : []
  const people = Array.isArray(r.people)
    ? r.people
        .map((p) => {
          const o = obj(p)
          const user = normaliseUser(o.user)
          return user ? { user, displayName: str(o.display_name) ?? user.name, count: num(o.count) } : null
        })
        .filter((p): p is BookPerson => p !== null)
    : []
  return {
    total: num(r.total, months.reduce((n, m) => n + m.items.length, 0)),
    people,
    availableMonths: Array.isArray(r.available_months)
      ? r.available_months.filter((m): m is string => typeof m === 'string')
      : months.map((m) => m.month),
    months,
  }
}

/** "3 calls · 2 voice notes · 1 letter" for a month header. */
export function countsText(counts: Record<BookKind, number>): string {
  return BOOK_KINDS.filter((k) => counts[k] > 0)
    .map((k) => `${counts[k]} ${KIND_LABELS[k][counts[k] === 1 ? 0 : 1]}`)
    .join(' · ')
}

function mustRecap(v: unknown): MonthRecap {
  const r = normaliseRecap(v)
  if (!r) throw new ApiError('unknown', 'The recap came back empty.', null)
  return r
}

export interface BookQuery {
  withId?: Id | null
  month?: string | null
  kinds?: BookKind[]
  /** Words to find, in either language. */
  q?: string
}

export const memoryBookApi = {
  book: async (userId: Id, q: BookQuery = {}) => {
    const params = new URLSearchParams({ tz: String(tzMinutes()) })
    if (q.withId !== undefined && q.withId !== null) params.set('with', String(q.withId))
    if (q.month) params.set('month', q.month)
    if (q.kinds?.length) params.set('kinds', q.kinds.join(','))
    if (q.q) params.set('q', q.q)
    return normaliseBook(await wishRequest<unknown>(`/users/${enc(userId)}/memory-book?${params.toString()}`))
  },
  recap: async (userId: Id, month: string, withId?: Id | null, refresh = false) =>
    mustRecap(
      await wishRequest<unknown>(
        `/users/${enc(userId)}/memory-book/recap`,
        jsonBody('POST', { month, with: withId ?? null, tz: tzMinutes(), refresh }),
      ),
    ),
  listen: async (userId: Id, month: string, withId?: Id | null) => {
    const r = mustRecap(
      await wishRequest<unknown>(
        `/users/${enc(userId)}/memory-book/recap/speak`,
        jsonBody('POST', { month, with: withId ?? null, tz: tzMinutes() }),
      ),
    )
    if (!r.audioUrl) throw new ApiError('unknown', 'The audio is not ready.', null)
    return r
  },
}
