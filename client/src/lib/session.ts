/**
 * The signed-in session: who you are and the token that proves it.
 *
 * Kept together under one localStorage key (`saath.session` = {user, token}). Every
 * fetcher in lib/ builds its request with `authInit()` and reports the status with
 * `noteStatus()`, so a 401 anywhere signs this browser out in one place and the app
 * shows "Please sign in again".
 */

export interface SessionUser {
  id: number | string
  name: string
  language: string
  voice_id: string | null
}

export interface Session {
  user: SessionUser
  token: string
}

const SESSION_KEY = 'saath.session'
/** Before sessions existed only the user was saved here. Such a sign-in has no token. */
const LEGACY_USER_KEY = 'saath.user'
const SECOND_KEY = 'saath.second'

export function isSecondPhone(): boolean {
  try {
    if (new URLSearchParams(window.location.search).get('as') === 'second') sessionStorage.setItem(SECOND_KEY, '1')
    return sessionStorage.getItem(SECOND_KEY) === '1'
  } catch {
    return false
  }
}

function store(): Storage | null {
  try {
    if (typeof localStorage === 'undefined') return null
    return isSecondPhone() ? sessionStorage : localStorage
  } catch {
    return null
  }
}

const isId = (v: unknown): v is number | string => typeof v === 'number' || (typeof v === 'string' && v !== '')

export function loadSession(): Session | null {
  const raw = store()?.getItem(SESSION_KEY)
  if (!raw) return null
  try {
    const s = JSON.parse(raw) as { user?: Partial<SessionUser>; token?: unknown }
    const u = s.user
    if (typeof s.token === 'string' && s.token && u && isId(u.id) && typeof u.name === 'string' && typeof u.language === 'string')
      return {
        token: s.token,
        user: { id: u.id, name: u.name, language: u.language, voice_id: typeof u.voice_id === 'string' ? u.voice_id : null },
      }
  } catch {
    /* fall through */
  }
  return null
}

export function getToken(): string | null {
  return loadSession()?.token ?? null
}

export function saveSession(session: Session): void {
  try {
    store()?.setItem(SESSION_KEY, JSON.stringify(session))
    store()?.removeItem(LEGACY_USER_KEY)
  } catch {
    /* storage full or blocked: this tab still works until it reloads */
  }
}

/** Remember the token from a sign-in, before the app has the user in state. */
export function saveToken(token: string, user: SessionUser): void {
  saveSession({ token, user })
}

/** Update the saved user (name, language, voice) and keep the token. No-op when signed out. */
export function updateSessionUser(user: SessionUser): void {
  const s = loadSession()
  if (s) saveSession({ token: s.token, user: { id: user.id, name: user.name, language: user.language, voice_id: user.voice_id ?? null } })
}

export function clearSession(): void {
  const s = store()
  s?.removeItem(SESSION_KEY)
  s?.removeItem(LEGACY_USER_KEY)
}

/** True when this browser was signed in before sessions existed (a user, but no token). */
export function hasLegacySignIn(): boolean {
  return !loadSession() && !!store()?.getItem(LEGACY_USER_KEY)
}

// ---------- requests ----------

/** Request options with Accept and, when signed in, the Authorization header. */
export function authInit(init: RequestInit = {}): RequestInit {
  const token = getToken()
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (token) headers.Authorization = `Bearer ${token}`
  return { ...init, headers: { ...headers, ...((init.headers as Record<string, string> | undefined) ?? {}) } }
}

type Listener = () => void
const listeners = new Set<Listener>()

/** Called when the server says the saved sign-in is no longer good. Returns an unsubscribe. */
export function onSignedOut(listener: Listener): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** Forget the session and tell the app, once per lost session. */
export function signedOutByServer(): void {
  if (!loadSession()) return
  clearSession()
  listeners.forEach((l) => l())
}

/** Every fetcher calls this with the response status. A 401 means the token is gone or expired. */
export function noteStatus(status: number): void {
  if (status === 401) signedOutByServer()
}

/** `token=` for a WebSocket URL (sockets can't send headers). Empty when signed out. */
export function tokenParam(): string {
  const token = getToken()
  return token ? `&token=${encodeURIComponent(token)}` : ''
}

/** WebSocket close code the server uses for a missing or expired token. */
export const WS_UNAUTHENTICATED = 4401
