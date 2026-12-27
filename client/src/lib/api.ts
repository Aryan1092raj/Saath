/**
 * Typed client for the Saath backend (see docs/CONTRACT.md). All calls go to
 * our own server and the browser never holds a key. Only DostLive talks to Sarvam itself.
 */
import type { LangCode } from './languages'
import { authInit, noteStatus, saveToken } from './session'

export type Id = number | string

export interface User {
  id: Id
  name: string
  language: LangCode
  voice_id: string | null
}

export interface Turn {
  id: Id
  speaker_id: Id
  listener_id: Id
  source_language: string
  target_language: string
  transcript: string
  translation: string
  audio_url: string | null
  voice: 'cloned' | 'bulbul' | string
  timings_ms?: { stt?: number; translate?: number; tts?: number; [k: string]: number | undefined }
  /** Group calls: everyone who heard the turn, and which languages it was voiced in. */
  listener_ids?: Id[]
  renditions?: TurnRendition[]
  /** True when this listener's language could not be made: original text only, no audio. */
  rendition_missing?: boolean
  /** Only in the speaker's own reply: languages that failed (the others still got it). */
  failed?: { language: string; listener_ids: Id[]; error?: { code?: string; message?: string } }[]
  created_at?: string
}

export interface TurnRendition {
  language: string
  listener_ids: Id[]
  voice: string
}

export interface RoomState {
  code: string
  users: User[]
  turns: Turn[]
  ended: boolean
  /** Who has the room open right now, when the server says (GET and join send it). */
  online?: Id[]
}

export interface CallSummary {
  summary: string
  follow_ups: string[]
  mood: string
}

export interface PastCall {
  code: string
  summary: string
  mood: string
  follow_ups: string[]
  with_name: string | null
  with_language: string | null
  when: string | null
}

export type ErrorCode =
  | 'no_audio'
  | 'audio_too_long'
  | 'out_of_credit'
  | 'bad_key'
  | 'rate_limited'
  | 'upstream_error'
  | 'no_consent'
  | 'not_found'
  | 'unauthenticated'
  | 'forbidden'
  | 'room_full'
  | 'network'
  | 'unknown'

export type VoiceVerdict = 'watermarked' | 'not_detected' | 'inconclusive'

const FRIENDLY: Record<ErrorCode, string> = {
  out_of_credit: 'Saath has used up its translation credit for now. Please try again a little later.',
  rate_limited: 'Lots of people are talking right now. Wait a few seconds and try again.',
  no_audio: "We couldn't hear anything. Tap to talk, speak close to the phone, then tap again to send.",
  audio_too_long: 'That was longer than 30 seconds. Try saying it in two shorter parts.',
  no_consent: 'Please tick the consent box before we save your voice.',
  upstream_error: 'The translation service had a hiccup. Please try that again.',
  bad_key: "Saath's server isn't set up correctly yet. Let whoever runs it know.",
  not_found: "We couldn't find that. Check the code and try again.",
  unauthenticated: 'Please sign in again.',
  forbidden: "That belongs to someone else's account, so Saath won't open it.",
  room_full: 'This call is full. Up to eight people can be in one call.',
  network: "Can't reach Saath. Check your internet connection and try again.",
  unknown: 'Something went wrong. Please try again.',
}

export class ApiError extends Error {
  constructor(
    readonly code: ErrorCode,
    readonly serverMessage: string | null,
    readonly status: number | null,
  ) {
    super(serverMessage ?? code)
    this.name = 'ApiError'
  }

  get friendly(): string {
    return friendlyMessage(this.code, this.serverMessage)
  }
}

const KNOWN_CODES = new Set<string>(Object.keys(FRIENDLY))

export function friendlyMessage(code: string, serverMessage?: string | null): string {
  if (KNOWN_CODES.has(code) && code !== 'unknown') return FRIENDLY[code as ErrorCode]
  return serverMessage?.trim() || FRIENDLY.unknown
}

/** Best-effort friendly text for anything thrown. */
export function describeError(err: unknown): string {
  if (err instanceof ApiError) return err.friendly
  if (err instanceof Error && err.message) return err.message
  return FRIENDLY.unknown
}

function codeFromStatus(status: number): ErrorCode {
  if (status === 402) return 'out_of_credit'
  if (status === 401) return 'unauthenticated'
  // A 403 says why in its own message (not in this call, not family...), so show that.
  if (status === 403) return 'unknown'
  if (status === 404) return 'not_found'
  if (status === 413) return 'audio_too_long'
  if (status === 429) return 'rate_limited'
  if (status >= 500) return 'upstream_error'
  return 'unknown'
}

const knownOr = (code: string): ErrorCode => (KNOWN_CODES.has(code) ? (code as ErrorCode) : 'unknown')

/** Turns an error response body into an ApiError. Accepts the contract shape and FastAPI's default. */
export function parseError(status: number, body: unknown): ApiError {
  const b = body as { error?: { code?: unknown; message?: unknown }; detail?: unknown } | null
  const rawCode = b?.error?.code
  const msg = b?.error?.message
  let message: string | null = typeof msg === 'string' ? msg : null
  if (!message && typeof b?.detail === 'string') message = b.detail
  if (!message && b?.detail && typeof b.detail === 'object') {
    const d = b.detail as { code?: unknown; message?: unknown }
    if (typeof d.message === 'string') message = d.message
    if (typeof d.code === 'string') return new ApiError(knownOr(d.code), message, status)
  }
  // A code from the server wins over the status: 413 file_too_large is a big photo, not a long
  // recording. Codes we have no text for keep the server's own message.
  if (typeof rawCode === 'string' && rawCode) return new ApiError(knownOr(rawCode), message, status)
  return new ApiError(codeFromStatus(status), message, status)
}

type FetchLike = typeof fetch
let fetcher: FetchLike = (...args) => fetch(...args)

/** Test hook. */
export function setFetcher(f: FetchLike): void {
  fetcher = f
}

export async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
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

const json = (data: unknown): RequestInit => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(data),
})

// ---------- normalisers: tolerate small shape differences from the server ----------

const asArray = <T>(v: unknown, key?: string): T[] => {
  if (Array.isArray(v)) return v as T[]
  if (key && v && typeof v === 'object' && Array.isArray((v as Record<string, unknown>)[key]))
    return (v as Record<string, unknown>)[key] as T[]
  return []
}

const asStrings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])

function normaliseSummary(raw: unknown): CallSummary {
  const r = (raw ?? {}) as Record<string, unknown>
  return {
    summary: typeof r.summary === 'string' ? r.summary : '',
    follow_ups: asStrings(r.follow_ups),
    mood: typeof r.mood === 'string' ? r.mood : '',
  }
}

export function normaliseRoom(raw: unknown, code: string): RoomState {
  const r = (raw ?? {}) as Record<string, unknown>
  const users = asArray<User>(r.users).length ? asArray<User>(r.users) : asArray<User>(r.participants)
  return {
    code: typeof r.code === 'string' ? r.code : code,
    users,
    turns: asArray<Turn>(r.turns),
    ended: r.ended === true || r.status === 'ended',
    ...(Array.isArray(r.online) ? { online: r.online.filter((v): v is Id => typeof v === 'number' || typeof v === 'string') } : {}),
  }
}

export function normalisePastCall(raw: unknown): PastCall {
  const r = (raw ?? {}) as Record<string, unknown>
  const other = (r.with ?? r.partner ?? r.other_user ?? null) as Record<string, unknown> | string | null
  const str = (v: unknown) => (typeof v === 'string' ? v : null)
  return {
    code: str(r.code) ?? str(r.room_code) ?? '',
    summary: str(r.summary) ?? '',
    mood: str(r.mood) ?? '',
    follow_ups: asStrings(r.follow_ups),
    with_name: typeof other === 'string' ? other : str(other?.name) ?? str(r.with_name) ?? str(r.partner_name),
    with_language: typeof other === 'object' && other ? str(other.language) : str(r.with_language),
    when: str(r.ended_at) ?? str(r.created_at) ?? str(r.started_at) ?? str(r.when),
  }
}

export function normaliseStarters(raw: unknown): string[] {
  if (Array.isArray(raw)) return asStrings(raw)
  const r = (raw ?? {}) as Record<string, unknown>
  for (const key of ['starters', 'suggestions', 'follow_ups', 'items']) {
    const list = asStrings(r[key])
    if (list.length) return list
  }
  return []
}

/** Save the token a sign-in returned and hand back the user without it. */
export function keepToken<T extends User & { token?: unknown }>(body: T): Omit<T, 'token'> {
  const { token, ...user } = body
  if (typeof token === 'string' && token) saveToken(token, { id: user.id, name: user.name, language: user.language, voice_id: user.voice_id ?? null })
  return user
}

// ---------- endpoints ----------

export const REACTIONS = ['heart', 'laugh', 'clap', 'namaste'] as const
export type Reaction = (typeof REACTIONS)[number]

export const api = {
  /** Servers that help two browsers find a direct path for video. */
  iceServers: async () => (await request<{ ice_servers: RTCIceServer[] }>('/ice-servers')).ice_servers,

  health: () => request<{ ok: boolean; key_set: boolean }>('/health'),

  /** Make an account. The session token in the reply is saved; the user comes back without it. */
  createUser: async (name: string, language: LangCode) => keepToken(await request<User & { token?: string }>('/users', json({ name, language }))),

  uploadVoice: (userId: Id, reference: Blob, consent: boolean) => {
    const form = new FormData()
    form.append('reference', reference, 'reference.wav')
    form.append('consent', consent ? 'true' : 'false')
    return request<{ voice_id: string }>(`/users/${encodeURIComponent(String(userId))}/voice`, {
      method: 'POST',
      body: form,
    })
  },

  /** Was this WAV made with Sarvam voice cloning? */
  checkVoice: (clip: File) => {
    const form = new FormData()
    form.append('clip', clip, clip.name)
    return request<{ verdict: VoiceVerdict; analysed_seconds: number }>('/voice-check', { method: 'POST', body: form })
  },

  createRoom: (hostUserId: Id) => request<{ code: string }>('/rooms', json({ host_user_id: hostUserId })),

  joinRoom: async (code: string, userId: Id) =>
    normaliseRoom(await request<unknown>(`/rooms/${encodeURIComponent(code)}/join`, json({ user_id: userId })), code),

  /** `key` names the recording: sending the same one again never posts it twice. */
  sendTurn: (code: string, userId: Id, audio: Blob, key: string) => {
    const form = new FormData()
    form.append('user_id', String(userId))
    form.append('client_key', key)
    form.append('audio', audio, 'turn.wav')
    return request<Turn>(`/rooms/${encodeURIComponent(code)}/turns`, { method: 'POST', body: form })
  },

  /** A typed message, translated and spoken like a recording. `key` works as in sendTurn. */
  sendText: (code: string, userId: Id, text: string, key: string) => {
    const form = new FormData()
    form.append('user_id', String(userId))
    form.append('client_key', key)
    form.append('text', text)
    return request<Turn>(`/rooms/${encodeURIComponent(code)}/turns`, { method: 'POST', body: form })
  },

  react: (code: string, reaction: Reaction) =>
    request<{ ok: boolean }>(`/rooms/${encodeURIComponent(code)}/reactions`, json({ reaction })),

  /** An earlier message in my own language (I joined after it was said). */
  translateTurn: (code: string, turnId: Id) =>
    request<Turn>(`/rooms/${encodeURIComponent(code)}/turns/${encodeURIComponent(String(turnId))}/translate`, { method: 'POST' }),

  endRoom: (code: string) => request<unknown>(`/rooms/${encodeURIComponent(code)}/end`, { method: 'POST' }),

  /** The memory of an ended call, or null while Saath is still writing it. */
  callMemory: async (code: string): Promise<CallSummary | null> => {
    const r = await request<{ status?: string }>(`/rooms/${encodeURIComponent(code)}/memory`)
    return r.status === 'ready' ? normaliseSummary(r) : null
  },

  pastCalls: async (userId: Id) =>
    asArray<unknown>(await request<unknown>(`/users/${encodeURIComponent(String(userId))}/calls`), 'calls').map(
      normalisePastCall,
    ),

  nextCall: async (userId: Id) =>
    normaliseStarters(await request<unknown>(`/users/${encodeURIComponent(String(userId))}/next-call`)),
}

/** Absolute URL for turn audio (server gives a path like /api/audio/1.wav). */
export function audioUrl(path: string | null | undefined): string | null {
  if (!path) return null
  if (/^(https?:|blob:|data:)/.test(path)) return path
  return path.startsWith('/') ? path : `/${path}`
}

/** Room codes are six characters; be forgiving about case, spaces and dashes. */
export function cleanRoomCode(input: string): string {
  return input.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6)
}

// ---------- group calls (up to eight people in one room) ----------

export interface RoomMember {
  user: User
  role: 'host' | 'member' | string
  active: boolean
  joinedAt: string | null
}

export interface GroupRoom extends Omit<RoomState, 'online'> {
  /** Everyone who has been in the call, host first, in join order. */
  members: RoomMember[]
  maxMembers: number
  seatsLeft: number
  /** Who has the room open right now (ids as strings), when the server says. */
  online: string[] | null
}

const toId = (v: unknown): Id | null => (typeof v === 'number' || typeof v === 'string' ? v : null)

/** Members, seats and presence from a room state. Older servers send only `users`. */
export function normaliseGroup(raw: unknown, code: string): GroupRoom {
  const base = normaliseRoom(raw, code)
  const r = (raw ?? {}) as Record<string, unknown>
  const members: RoomMember[] = []
  for (const m of asArray<Record<string, unknown>>(r.members)) {
    const u = (m?.user ?? null) as Partial<User> | null
    if (!u || toId(u.id) === null || typeof u.name !== 'string') continue
    members.push({
      user: { id: u.id as Id, name: u.name, language: u.language as LangCode, voice_id: typeof u.voice_id === 'string' ? u.voice_id : null },
      role: typeof m.role === 'string' ? m.role : 'member',
      active: m.active !== false,
      joinedAt: typeof m.joined_at === 'string' ? m.joined_at : null,
    })
  }
  const list = members.length ? members : base.users.map((user, i) => ({ user, role: i === 0 ? 'host' : 'member', active: true, joinedAt: null }))
  const maxMembers = typeof r.max_members === 'number' && r.max_members >= 2 ? r.max_members : Math.max(2, list.length)
  const active = list.filter((m) => m.active).length
  return {
    ...base,
    members: list,
    maxMembers,
    seatsLeft: typeof r.seats_left === 'number' ? Math.max(0, r.seats_left) : Math.max(0, maxMembers - active),
    online: Array.isArray(r.online) ? r.online.map((x) => String(x)) : null,
  }
}

export const groupApi = {
  /** Take a seat (or come back to yours). 409 `room_full` when every seat is taken. */
  join: async (code: string, userId: Id) =>
    normaliseGroup(await request<unknown>(`/rooms/${encodeURIComponent(code)}/join`, json({ user_id: userId })), code),

  /** The call as it stands now, for when the live connection is down. */
  get: async (code: string) => normaliseGroup(await request<unknown>(`/rooms/${encodeURIComponent(code)}`), code),

  /** Alone in your own call: bring in Dost (AI), who speaks `language`. */
  inviteCompanion: async (code: string, language: LangCode) =>
    normaliseGroup(await request<unknown>(`/rooms/${encodeURIComponent(code)}/companion`, json({ language })), code),

  /** Give up your seat; the call goes on for the others. */
  leave: (code: string, userId: Id) =>
    request<{ left: boolean }>(`/rooms/${encodeURIComponent(code)}/leave`, json({ user_id: userId })),
}
