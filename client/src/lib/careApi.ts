/**
 * Client for care notes (Sarvam Prism after each call) and voice letters (Sarvam
 * Dictate). See "Care notes" and "Voice letters" in docs/CONTRACT.md.
 * Every shape is normalised, so an odd field never breaks a screen.
 */
import { ApiError, parseError, type Id, type User } from './api'
import { authInit, noteStatus } from './session'
import { normaliseUser } from './familyApi'

// ---------- shared request plumbing ----------

type FetchLike = typeof fetch
let fetcher: FetchLike = (...args) => fetch(...args)

/** Test hook, like setFetcher in api.ts. */
export function setCareFetcher(f: FetchLike): void {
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

const post = (data: unknown): RequestInit => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(data),
})

const enc = (v: Id | string) => encodeURIComponent(String(v))
const str = (v: unknown): string | null => (typeof v === 'string' ? v : null)
const num = (v: unknown, fallback = 0): number => (typeof v === 'number' && Number.isFinite(v) ? v : fallback)
const apiPath = (v: unknown): string | null => (typeof v === 'string' && v.startsWith('/api/') ? v : null)

// ---------- care notes ----------

export type CareKind = 'health' | 'low_mood' | 'follow_up' | 'safety'
export type CareStatus = 'pending' | 'ready' | 'skipped' | 'failed' | 'none'

export interface CareNote {
  id: number
  roomCode: string
  kind: CareKind | string
  label: string
  headline: string
  suggestion: string
  probability: number
  about: User | null
  evidence: { text: string; language: string; speakerId: Id } | null
  done: boolean
  /** Only on the per-person list. */
  withUser: User | null
  callAt: string | null
}

export interface RoomCare {
  status: CareStatus
  reason: string | null
  threshold: number
  notes: CareNote[]
  checked: { kind: string; label: string; probability: number; flagged: boolean }[]
}

export interface UserCare {
  openCount: number
  notes: CareNote[]
  byPerson: { user: User; count: number; kinds: string[] }[]
}

const STATUSES: CareStatus[] = ['pending', 'ready', 'skipped', 'failed', 'none']

export function normaliseCareNote(raw: unknown): CareNote | null {
  const r = (raw ?? {}) as Record<string, unknown>
  if (typeof r.id !== 'number' || typeof r.headline !== 'string') return null
  const ev = (r.evidence ?? null) as Record<string, unknown> | null
  return {
    id: r.id,
    roomCode: str(r.room_code) ?? '',
    kind: str(r.kind) ?? 'note',
    label: str(r.label) ?? 'Note',
    headline: r.headline,
    suggestion: str(r.suggestion) ?? '',
    probability: Math.max(0, Math.min(1, num(r.probability))),
    about: normaliseUser(r.about),
    evidence:
      ev && typeof ev.text === 'string' && ev.text.trim()
        ? { text: ev.text, language: str(ev.language) ?? '', speakerId: (ev.speaker_id as Id) ?? '' }
        : null,
    done: r.done === true,
    withUser: normaliseUser(r.with),
    callAt: str(r.call_at),
  }
}

const notesOf = (v: unknown): CareNote[] =>
  Array.isArray(v) ? v.map(normaliseCareNote).filter((n): n is CareNote => n !== null) : []

export function normaliseRoomCare(raw: unknown): RoomCare {
  const r = (raw ?? {}) as Record<string, unknown>
  const status = STATUSES.includes(r.status as CareStatus) ? (r.status as CareStatus) : 'none'
  const checked = Array.isArray(r.checked)
    ? r.checked
        .map((c) => (c ?? {}) as Record<string, unknown>)
        .filter((c) => typeof c.kind === 'string')
        .map((c) => ({
          kind: c.kind as string,
          label: str(c.label) ?? (c.kind as string),
          probability: Math.max(0, Math.min(1, num(c.probability))),
          flagged: c.flagged === true,
        }))
    : []
  return {
    status,
    reason: str(r.reason),
    threshold: num(r.threshold, 0.6),
    notes: notesOf(r.notes),
    checked,
  }
}

export function normaliseUserCare(raw: unknown): UserCare {
  const r = (raw ?? {}) as Record<string, unknown>
  const notes = notesOf(r.notes)
  const byPerson = Array.isArray(r.by_person)
    ? r.by_person
        .map((p) => {
          const o = (p ?? {}) as Record<string, unknown>
          const user = normaliseUser(o.user)
          if (!user) return null
          const kinds = Array.isArray(o.kinds) ? o.kinds.filter((k): k is string => typeof k === 'string') : []
          return { user, count: num(o.count), kinds }
        })
        .filter((p): p is UserCare['byPerson'][number] => p !== null)
    : []
  return { openCount: num(r.open_count, notes.length), notes, byPerson }
}

/** "82%" from 0.82: how sure the model was, said plainly. */
export function percent(p: number): string {
  return `${Math.round(Math.max(0, Math.min(1, p)) * 100)}%`
}

export const careApi = {
  room: async (code: string, userId: Id) =>
    normaliseRoomCare(await request<unknown>(`/rooms/${enc(code)}/care?user_id=${enc(userId)}`)),
  retry: async (code: string, userId: Id) =>
    normaliseRoomCare(await request<unknown>(`/rooms/${enc(code)}/care/retry`, post({ user_id: userId }))),
  forUser: async (userId: Id) => normaliseUserCare(await request<unknown>(`/users/${enc(userId)}/care`)),
  setDone: async (noteId: number, userId: Id, done: boolean) =>
    normaliseCareNote(await request<unknown>(`/care/${enc(noteId)}/done`, post({ user_id: userId, done }))),
}

// ---------- voice letters ----------

export interface Letter {
  id: number
  sender: User | null
  recipient: User | null
  senderId: Id
  recipientId: Id
  sourceLanguage: string
  targetLanguage: string
  text: string
  translation: string
  preview: string
  degraded: boolean
  durationS: number
  voice: string | null
  audioUrl: string | null
  createdAt: string | null
  unread: boolean
  /** The day it may be opened, when the sender chose one. */
  opensAt: string | null
  /** Still waiting for that day; its words are empty for the recipient. */
  sealed: boolean
}

export interface LetterBox {
  inbox: Letter[]
  sent: Letter[]
  unread: number
}

export const LETTER_MAX_SECONDS = 300
/** Dictate takes clips of at most 30 s; cut a little early. */
export const LETTER_CHUNK_SECONDS = 28

export function normaliseLetter(raw: unknown): Letter | null {
  const r = (raw ?? {}) as Record<string, unknown>
  if (typeof r.id !== 'number' || typeof r.translation !== 'string') return null
  const translation = r.translation
  return {
    id: r.id,
    sender: normaliseUser(r.sender),
    recipient: normaliseUser(r.recipient),
    senderId: (r.sender_id as Id) ?? '',
    recipientId: (r.recipient_id as Id) ?? '',
    sourceLanguage: str(r.source_language) ?? '',
    targetLanguage: str(r.target_language) ?? '',
    text: str(r.text) ?? '',
    translation,
    preview: str(r.preview) ?? translation.slice(0, 140),
    degraded: r.degraded === true,
    durationS: num(r.duration_s),
    voice: str(r.voice),
    audioUrl: apiPath(r.audio_url),
    createdAt: str(r.created_at),
    unread: r.unread === true,
    opensAt: str(r.opens_at),
    sealed: r.sealed === true,
  }
}

const lettersOf = (v: unknown): Letter[] =>
  Array.isArray(v) ? v.map(normaliseLetter).filter((l): l is Letter => l !== null) : []

export function normaliseLetterBox(raw: unknown): LetterBox {
  const r = (raw ?? {}) as Record<string, unknown>
  const inbox = lettersOf(r.inbox)
  return { inbox, sent: lettersOf(r.sent), unread: num(r.unread, inbox.filter((l) => l.unread).length) }
}

function mustLetter(v: unknown): Letter {
  const l = normaliseLetter(v)
  if (!l) throw new ApiError('unknown', 'The server sent back something unexpected.', null)
  return l
}

export const lettersApi = {
  /** `openOn` ("2026-12-31") seals the letter until that day begins here. */
  send: async (senderId: Id, recipientId: Id, parts: Blob[], openOn = '') => {
    const form = new FormData()
    form.append('sender_id', String(senderId))
    form.append('recipient_id', String(recipientId))
    if (openOn) {
      form.append('open_on', openOn)
      form.append('tz', String(-new Date(`${openOn}T00:00`).getTimezoneOffset()))
    }
    parts.forEach((p, i) => form.append('audio', p, `part-${i + 1}.wav`))
    return mustLetter(await request<unknown>('/letters', { method: 'POST', body: form }))
  },
  sendTyped: async (senderId: Id, recipientId: Id, text: string, clientKey: string) => {
    const form = new FormData()
    form.append('client_key', clientKey)
    form.append('sender_id', String(senderId))
    form.append('recipient_id', String(recipientId))
    form.append('text', text)
    return mustLetter(await request<unknown>('/letters', { method: 'POST', body: form }))
  },
  list: async (userId: Id) => normaliseLetterBox(await request<unknown>(`/users/${enc(userId)}/letters`)),
  markRead: async (letterId: number, userId: Id) =>
    mustLetter(await request<unknown>(`/letters/${enc(letterId)}/read`, post({ user_id: userId }))),
  speak: async (letterId: number, userId: Id) => {
    const r = await request<{ audio_url?: unknown; voice?: unknown }>(`/letters/${enc(letterId)}/speak`, post({ user_id: userId }))
    const url = apiPath(r?.audio_url)
    if (!url) throw new ApiError('unknown', 'The audio is not ready.', null)
    return { audioUrl: url, voice: str(r?.voice) }
  },
}
