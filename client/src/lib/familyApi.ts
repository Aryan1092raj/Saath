/**
 * Client for the family features: family circle, nicknames, weekly streak with
 * nudges, and translated voice notes (see "Family" in docs/CONTRACT.md).
 * Shapes are normalised so a missing or odd field never breaks Home.
 */
import { ApiError, parseError, type Id, type User } from './api'
import { authInit, noteStatus } from './session'
import { isLangCode, type LangCode } from './languages'

export interface FamilyMember {
  user: User
  nickname: string | null
  displayName: string
  lastCallAt: string | null
  daysSince: number | null
  callCount: number
  lastRoomCode: string | null
  starters: string[]
  unreadNotes: number
}

export interface Nudge {
  user: User
  displayName: string
  daysSince: number
  starters: string[]
}

export interface StreakWeek {
  weekStart: string
  called: boolean
}

export interface Streak {
  currentWeeks: number
  bestWeeks: number
  calledThisWeek: boolean
  atRisk: boolean
  totalCalls: number
  history: StreakWeek[]
  nudges: Nudge[]
}

export interface VoiceNote {
  id: number
  sender: User | null
  recipient: User | null
  senderId: Id
  recipientId: Id
  replyToId: number | null
  sourceLanguage: string
  targetLanguage: string
  transcript: string
  translation: string
  voice: string
  audioUrl: string | null
  durationS: number
  createdAt: string | null
  unread: boolean
}

/** Who a new voice note goes to, and the note it answers, if any. */
export interface NoteTarget {
  user: User
  displayName: string
  replyToId?: number | null
}

export interface NotesBox {
  inbox: VoiceNote[]
  sent: VoiceNote[]
  unread: number
}

type FetchLike = typeof fetch
let fetcher: FetchLike = (...args) => fetch(...args)

/** Test hook, like setFetcher in api.ts. */
export function setFamilyFetcher(f: FetchLike): void {
  fetcher = f
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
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

const uid = (id: Id) => encodeURIComponent(String(id))

/** Minutes east of UTC, so the server counts days and weeks in the user's own time. */
export function tzMinutes(): number {
  const off = -new Date().getTimezoneOffset()
  return Number.isFinite(off) ? Math.max(-720, Math.min(840, Math.round(off))) : 0
}

// ---------- normalisers ----------

type Obj = Record<string, unknown>
const obj = (v: unknown): Obj => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : {})
const str = (v: unknown): string | null => (typeof v === 'string' ? v : null)
const num = (v: unknown, fallback = 0): number => (typeof v === 'number' && Number.isFinite(v) ? v : fallback)
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])
const list = (v: unknown, key: string): unknown[] => {
  if (Array.isArray(v)) return v
  const inner = obj(v)[key]
  return Array.isArray(inner) ? inner : []
}

export function normaliseUser(raw: unknown): User | null {
  const r = obj(raw)
  const id = r.id
  if ((typeof id !== 'number' && typeof id !== 'string') || typeof r.name !== 'string') return null
  const language: LangCode = isLangCode(r.language) ? r.language : 'en-IN'
  return { id, name: r.name, language, voice_id: str(r.voice_id) }
}

export function normaliseMember(raw: unknown): FamilyMember | null {
  const r = obj(raw)
  const user = normaliseUser(r.user)
  if (!user) return null
  const nickname = str(r.nickname)?.trim() || null
  return {
    user,
    nickname,
    displayName: str(r.display_name)?.trim() || nickname || user.name,
    lastCallAt: str(r.last_call_at),
    daysSince: typeof r.days_since_last_call === 'number' ? r.days_since_last_call : null,
    callCount: num(r.call_count),
    lastRoomCode: str(r.last_room_code),
    starters: strings(r.starters),
    unreadNotes: num(r.unread_notes),
  }
}

export function normaliseStreak(raw: unknown): Streak {
  const r = obj(raw)
  const nudges: Nudge[] = []
  for (const n of list(r.nudges, 'nudges')) {
    const o = obj(n)
    const user = normaliseUser(o.user)
    if (!user) continue
    nudges.push({
      user,
      displayName: str(o.display_name)?.trim() || user.name,
      daysSince: num(o.days_since_last_call),
      starters: strings(o.starters).slice(0, 2),
    })
  }
  return {
    currentWeeks: num(r.current_weeks),
    bestWeeks: num(r.best_weeks),
    calledThisWeek: r.called_this_week === true,
    atRisk: r.at_risk === true,
    totalCalls: num(r.total_calls),
    history: list(r.history, 'history')
      .map((w) => obj(w))
      .filter((w) => typeof w.week_start === 'string')
      .map((w) => ({ weekStart: w.week_start as string, called: w.called === true })),
    nudges,
  }
}

export function normaliseNote(raw: unknown): VoiceNote | null {
  const r = obj(raw)
  if (typeof r.id !== 'number') return null
  const senderId = r.sender_id
  const recipientId = r.recipient_id
  if ((typeof senderId !== 'number' && typeof senderId !== 'string') || (typeof recipientId !== 'number' && typeof recipientId !== 'string'))
    return null
  return {
    id: r.id,
    sender: normaliseUser(r.sender),
    recipient: normaliseUser(r.recipient),
    senderId,
    recipientId,
    replyToId: typeof r.reply_to_id === 'number' ? r.reply_to_id : null,
    sourceLanguage: str(r.source_language) ?? '',
    targetLanguage: str(r.target_language) ?? '',
    transcript: str(r.transcript) ?? '',
    translation: str(r.translation) ?? '',
    voice: str(r.voice) ?? 'bulbul',
    audioUrl: str(r.audio_url),
    durationS: num(r.duration_s),
    createdAt: str(r.created_at),
    unread: r.unread === true || (r.unread === undefined && r.read_at === null),
  }
}

const notes = (v: unknown): VoiceNote[] =>
  (Array.isArray(v) ? v : []).map(normaliseNote).filter((n): n is VoiceNote => n !== null)

export function normaliseNotesBox(raw: unknown): NotesBox {
  const r = obj(raw)
  const inbox = notes(r.inbox)
  return {
    inbox,
    sent: notes(r.sent),
    unread: typeof r.unread === 'number' ? r.unread : inbox.filter((n) => n.unread).length,
  }
}

// ---------- endpoints ----------

export const familyApi = {
  family: async (userId: Id) =>
    list(await request<unknown>(`/users/${uid(userId)}/family?tz=${tzMinutes()}`), 'family')
      .map(normaliseMember)
      .filter((m): m is FamilyMember => m !== null),

  setNickname: async (userId: Id, otherId: Id, nickname: string) => {
    const r = obj(
      await request<unknown>(`/users/${uid(userId)}/family/${uid(otherId)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ nickname: nickname.trim() || null }),
      }),
    )
    return { nickname: str(r.nickname), displayName: str(r.display_name) ?? '' }
  },

  streak: async (userId: Id) => normaliseStreak(await request<unknown>(`/users/${uid(userId)}/streak?tz=${tzMinutes()}`)),

  notes: async (userId: Id) => normaliseNotesBox(await request<unknown>(`/users/${uid(userId)}/notes`)),

  sendNote: async (senderId: Id, recipientId: Id, audio: Blob, replyToId?: number | null) => {
    const form = new FormData()
    form.append('sender_id', String(senderId))
    form.append('recipient_id', String(recipientId))
    if (replyToId) form.append('reply_to_id', String(replyToId))
    form.append('audio', audio, 'note.wav')
    const note = normaliseNote(await request<unknown>('/notes', { method: 'POST', body: form }))
    if (!note) throw new ApiError('unknown', 'The note came back in an odd shape', null)
    return note
  },

  sendTypedNote: async (senderId: Id, recipientId: Id, text: string, clientKey: string, replyToId?: number | null) => {
    const form = new FormData()
    form.append('client_key', clientKey)
    form.append('sender_id', String(senderId))
    form.append('recipient_id', String(recipientId))
    if (replyToId) form.append('reply_to_id', String(replyToId))
    form.append('text', text)
    const note = normaliseNote(await request<unknown>('/notes', { method: 'POST', body: form }))
    if (!note) throw new ApiError('unknown', 'The note came back in an odd shape', null)
    return note
  },

  markRead: async (noteId: number, userId: Id) =>
    normaliseNote(
      await request<unknown>(`/notes/${encodeURIComponent(String(noteId))}/read`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ user_id: userId }),
      }),
    ),
}

/** "today", "yesterday", "3 days ago", "2 weeks ago". */
export function agoText(days: number | null | undefined): string {
  if (days === null || days === undefined || !Number.isFinite(days) || days < 0) return ''
  if (days === 0) return 'today'
  if (days === 1) return 'yesterday'
  if (days < 14) return `${days} days ago`
  if (days < 60) return `${Math.floor(days / 7)} weeks ago`
  return `${Math.floor(days / 30)} months ago`
}

/** Days since an ISO time, by the local calendar. */
export function daysSinceIso(iso: string | null | undefined, now: Date = new Date()): number | null {
  if (!iso) return null
  const t = new Date(iso)
  if (Number.isNaN(t.getTime())) return null
  const a = new Date(t.getFullYear(), t.getMonth(), t.getDate()).getTime()
  const b = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  return Math.max(0, Math.round((b - a) / 86_400_000))
}
