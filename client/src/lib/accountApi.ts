/**
 * Settings and privacy: who is signed in, where, signing out, deleting a cloned voice,
 * downloading your data and deleting your account. See "Sessions" in docs/CONTRACT.md.
 */
import { ApiError, parseError, type Id, type User } from './api'
import { authInit, clearSession, noteStatus } from './session'

type FetchLike = typeof fetch
let fetcher: FetchLike = (...args) => fetch(...args)

/** Test hook, like setFetcher in api.ts. */
export function setAccountFetcher(f: FetchLike): void {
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

const send = (method: string, data?: unknown): RequestInit =>
  data === undefined
    ? { method }
    : { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) }

const uid = (id: Id) => encodeURIComponent(String(id))

export interface SignedInDevice {
  id: number
  createdAt: string | null
  lastSeenAt: string | null
  device: string
  current: boolean
}

/** "Chrome on Android" from a user agent; good enough to tell your devices apart. */
export function describeDevice(userAgent: string): string {
  const ua = userAgent || ''
  const browser = /Edg\//.test(ua)
    ? 'Edge'
    : /OPR\//.test(ua)
      ? 'Opera'
      : /Firefox\//.test(ua)
        ? 'Firefox'
        : /Chrome\//.test(ua)
          ? 'Chrome'
          : /Safari\//.test(ua)
            ? 'Safari'
            : ''
  const os = /Android/.test(ua)
    ? 'Android'
    : /iPhone|iPad|iPod/.test(ua)
      ? 'iPhone'
      : /Windows/.test(ua)
        ? 'Windows'
        : /Mac OS X|Macintosh/.test(ua)
          ? 'Mac'
          : /Linux/.test(ua)
            ? 'Linux'
            : ''
  if (browser && os) return `${browser} on ${os}`
  return browser || os || (ua ? ua.slice(0, 40) : 'Unknown device')
}

const str = (v: unknown): string | null => (typeof v === 'string' ? v : null)

export function normaliseDevices(raw: unknown): SignedInDevice[] {
  const list = (raw as { sessions?: unknown } | null)?.sessions
  if (!Array.isArray(list)) return []
  return list
    .filter((s): s is Record<string, unknown> => !!s && typeof s === 'object' && typeof (s as { id?: unknown }).id === 'number')
    .map((s) => ({
      id: s.id as number,
      createdAt: str(s.created_at),
      lastSeenAt: str(s.last_seen_at),
      device: describeDevice(str(s.user_agent) ?? ''),
      current: s.current === true,
    }))
}

export type VoiceUpstream = 'deleted' | 'none' | 'unsupported' | 'failed'

export const accountApi = {
  /** Who this browser is signed in as; a 401 here signs the browser out. */
  me: () => request<User & { email?: string | null }>('/auth/me'),

  devices: async () => normaliseDevices(await request<unknown>('/auth/sessions')),

  signOutDevice: (sessionId: number) => request<{ revoked: number }>(`/auth/sessions/${sessionId}`, send('DELETE')),

  /** Sign this browser out. The local session goes even if the server can't be reached. */
  signOut: async () => {
    try {
      await request('/auth/logout', send('POST'))
    } finally {
      clearSession()
    }
  },

  /** Sign out on every device, this one included. */
  signOutEverywhere: async () => {
    try {
      return await request<{ revoked: number }>('/auth/logout-all', send('POST'))
    } finally {
      clearSession()
    }
  },

  updateProfile: (userId: Id, patch: { name?: string; language?: string }) =>
    request<User>(`/users/${uid(userId)}`, send('PATCH', patch)),

  deleteVoice: (userId: Id) =>
    request<{ user: User; upstream: VoiceUpstream }>(`/users/${uid(userId)}/voice`, send('DELETE')),

  /** The key a person's Sarvam Cowork agent uses to read their family week; null when there is none. */
  coworkKey: async (userId: Id): Promise<{ lastUsedAt: string | null } | null> => {
    const { key } = await request<{ key: { last_used_at: string | null } | null }>(`/users/${uid(userId)}/cowork-key`)
    return key && { lastUsedAt: str(key.last_used_at) }
  },

  /** Makes a new key (the old one stops working). The server shows it only this once. */
  makeCoworkKey: async (userId: Id): Promise<string> =>
    (
      await request<{ secret: string }>(
        `/users/${uid(userId)}/cowork-key`,
        send('POST', { tz: -new Date().getTimezoneOffset() }),
      )
    ).secret,

  removeCoworkKey: (userId: Id) => request<{ removed: number }>(`/users/${uid(userId)}/cowork-key`, send('DELETE')),

  /** Everything of yours as JSON, ready to save as a file. */
  exportData: async (userId: Id): Promise<Blob> => {
    const data = await request<unknown>(`/users/${uid(userId)}/export`)
    return new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })
  },

  /** Delete the account. `confirm` must be the word the person typed (DELETE). */
  deleteAccount: async (userId: Id, confirm: string) => {
    const out = await request<{ deleted: boolean; voice_upstream: VoiceUpstream; removed: Record<string, number> }>(
      `/users/${uid(userId)}`,
      send('DELETE', { confirm }),
    )
    clearSession()
    return out
  },
}
