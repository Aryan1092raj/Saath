/**
 * Client for the photo-sharing, spoken-recap and Roman-caption endpoints
 * (see "Share, recap, captions" in docs/CONTRACT.md). Kept apart from api.ts.
 */
import { ApiError, parseError, type Id, type Turn } from './api'
import { authInit, noteStatus } from './session'

export interface Share {
  id: Id
  room_code: string
  sharer_id: Id
  listener_id: Id
  kind: 'image' | 'pdf'
  source_language: string | null
  target_language: string
  original_text: string
  translation: string
  truncated: boolean
  image_url: string | null
  audio_url: string | null
  created_at?: string
}

export interface Recap {
  text: string
  language: string
  audio_url: string
  cached: boolean
}

/** Per turn: Roman-script versions of each side, null when the side is already Roman or English. */
export type RomanCaptions = Record<string, { transcript: string | null; translation: string | null }>

/** Fields the server adds to each turn for language detection. */
export interface TurnLanguage {
  speaker_language?: string | null
  language_switched?: boolean
  created_at?: string
}
export type TurnWithLanguage = Turn & TurnLanguage

export const SHARE_MAX_BYTES = 5 * 1024 * 1024
export const SHARE_ACCEPT = 'image/jpeg,image/png,image/webp,application/pdf'

const SHARE_FRIENDLY: Record<string, string> = {
  bad_file: 'Send a photo (JPG or PNG) or a one-page PDF.',
  file_too_large: 'That file is bigger than 5 MB. Try a smaller photo.',
  no_text: 'No writing was found in that photo. Try a closer, brighter shot.',
  not_in_room: 'You are not part of this call.',
  conflict: 'That isn\'t ready yet. Try again in a moment.',
}

/** An error with text that is safe to show to the person. */
export class ShareError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: number | null,
  ) {
    super(message)
    this.name = 'ShareError'
  }
}

function toShareError(status: number, body: unknown): ShareError {
  const b = body as { error?: { code?: unknown; message?: unknown } } | null
  const code = typeof b?.error?.code === 'string' ? b.error.code : ''
  const message = typeof b?.error?.message === 'string' ? b.error.message : null
  if (code && code in SHARE_FRIENDLY) {
    // For these the server text says which rule failed (e.g. "This PDF has more than one page").
    const useServer = (code === 'bad_file' || code === 'conflict') && message
    return new ShareError(code, useServer ? message : SHARE_FRIENDLY[code], status)
  }
  const api: ApiError = parseError(status, body)
  return new ShareError(api.code, api.friendly, status)
}

type FetchLike = typeof fetch
let fetcher: FetchLike = (...args) => fetch(...args)

/** Test hook. */
export function setShareFetcher(f: FetchLike): void {
  fetcher = f
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  let res: Response
  try {
    res = await fetcher(`/api${path}`, authInit(init))
  } catch {
    throw new ShareError('network', "Can't reach Saath. Check your internet connection and try again.", null)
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
  if (!res.ok) throw toShareError(res.status, body)
  return body as T
}

const post = (data: unknown): RequestInit => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(data),
})

const enc = (v: Id | string) => encodeURIComponent(String(v))

/** Checks done before upload. Returns a message to show, or null when the file is fine. */
export function checkShareFile(file: { type: string; size: number }): string | null {
  const okType = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'].includes(file.type)
  if (!okType) return SHARE_FRIENDLY.bad_file
  if (file.size <= 0) return 'That file is empty.'
  // Big photos are shrunk in the browser before upload, so only PDFs must already fit.
  if (file.type === 'application/pdf' && file.size > SHARE_MAX_BYTES) return SHARE_FRIENDLY.file_too_large
  return null
}

/** True when the browser should redraw the photo as a JPEG before upload. */
export function needsConversion(file: { type: string; size: number }): boolean {
  return file.type === 'image/webp' || (file.type.startsWith('image/') && file.size > SHARE_MAX_BYTES)
}

/**
 * WEBP isn't read by Sarvam Vision, and phone photos can pass 5 MB, so redraw
 * those as a JPEG no wider or taller than 2,000 px. Other files pass through.
 */
export async function prepareShareFile(file: File): Promise<Blob> {
  if (!needsConversion(file)) return file
  const bitmap = await createImageBitmap(file)
  try {
    const scale = Math.min(1, 2000 / Math.max(bitmap.width, bitmap.height))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(bitmap.width * scale))
    canvas.height = Math.max(1, Math.round(bitmap.height * scale))
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new ShareError('bad_file', 'This browser could not prepare the photo.', null)
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.85))
    if (!blob) throw new ShareError('bad_file', 'This browser could not prepare the photo.', null)
    if (blob.size > SHARE_MAX_BYTES) throw new ShareError('file_too_large', SHARE_FRIENDLY.file_too_large, null)
    return blob
  } finally {
    bitmap.close()
  }
}

function fileName(blob: Blob): string {
  if (blob.type === 'application/pdf') return 'share.pdf'
  if (blob.type === 'image/png') return 'share.png'
  return 'share.jpg'
}

export const shareApi = {
  share: (code: string, userId: Id, file: Blob, language?: string) => {
    const form = new FormData()
    form.append('user_id', String(userId))
    form.append('file', file, fileName(file))
    if (language) form.append('language', language)
    return request<Share>(`/rooms/${enc(code)}/shares`, { method: 'POST', body: form })
  },

  list: async (code: string) => (await request<{ shares?: Share[] }>(`/rooms/${enc(code)}/shares`)).shares ?? [],

  speak: (shareId: Id, userId: Id) =>
    request<{ audio_url: string }>(`/shares/${enc(shareId)}/speak`, post({ user_id: userId })),

  recap: (code: string, userId: Id) => request<Recap>(`/rooms/${enc(code)}/recap`, post({ user_id: userId })),

  roman: async (code: string, userId: Id, turnIds: Id[]) =>
    (
      await request<{ captions?: RomanCaptions }>(
        `/rooms/${enc(code)}/roman`,
        post({ user_id: userId, turn_ids: turnIds.slice(0, 50).map(Number) }),
      )
    ).captions ?? {},
}

/** Parse a `share` WebSocket payload; null when it isn't a usable share. */
export function parseShare(v: unknown): Share | null {
  if (!v || typeof v !== 'object') return null
  const s = v as Partial<Share>
  if ((typeof s.id !== 'number' && typeof s.id !== 'string') || typeof s.translation !== 'string') return null
  return {
    id: s.id,
    room_code: typeof s.room_code === 'string' ? s.room_code : '',
    sharer_id: s.sharer_id ?? '',
    listener_id: s.listener_id ?? '',
    kind: s.kind === 'pdf' ? 'pdf' : 'image',
    source_language: typeof s.source_language === 'string' ? s.source_language : null,
    target_language: typeof s.target_language === 'string' ? s.target_language : '',
    original_text: typeof s.original_text === 'string' ? s.original_text : '',
    translation: s.translation,
    truncated: s.truncated === true,
    image_url: typeof s.image_url === 'string' && s.image_url.startsWith('/api/') ? s.image_url : null,
    audio_url: typeof s.audio_url === 'string' && s.audio_url.startsWith('/api/') ? s.audio_url : null,
    created_at: typeof s.created_at === 'string' ? s.created_at : undefined,
  }
}

// ---------- the last call, so the summary screen can ask for its recap ----------

const LAST_CALL_KEY = 'saath.lastCall'

export function rememberCall(code: string, userId: Id): void {
  try {
    sessionStorage.setItem(LAST_CALL_KEY, JSON.stringify({ code, userId }))
  } catch {
    /* storage off */
  }
}

export function lastCall(): { code: string; userId: Id } | null {
  try {
    const raw = sessionStorage.getItem(LAST_CALL_KEY)
    if (!raw) return null
    const v = JSON.parse(raw) as { code?: unknown; userId?: unknown }
    if (typeof v.code !== 'string' || !/^[A-Z0-9]{6}$/.test(v.code)) return null
    if (typeof v.userId !== 'number' && typeof v.userId !== 'string') return null
    return { code: v.code, userId: v.userId }
  } catch {
    return null
  }
}

// ---------- caption toggle ----------

const ROMAN_KEY = 'saath.romanCaptions'

export function loadRomanPref(): boolean {
  try {
    return localStorage.getItem(ROMAN_KEY) === '1'
  } catch {
    return false
  }
}

export function saveRomanPref(on: boolean): void {
  try {
    localStorage.setItem(ROMAN_KEY, on ? '1' : '0')
  } catch {
    /* storage off */
  }
}
