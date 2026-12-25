/**
 * "Continue with Google" via Google Identity Services (GIS).
 *
 * The GIS script gives us a signed ID token (the "credential"). We post it to our
 * backend, which checks it with Google's keys and finds or makes the user. No
 * redirect, no client secret, nothing from Google is trusted in the browser.
 */
import { ApiError, keepToken, parseError, type Id, type User } from './api'
import { authInit, noteStatus } from './session'
import type { LangCode } from './languages'

export const GIS_SRC = 'https://accounts.google.com/gsi/client'
const SCRIPT_TIMEOUT_MS = 10_000

export interface GoogleUser extends User {
  email: string | null
  picture: string | null
  needs_language: boolean
}

// ---- minimal typings for the parts of window.google we use ----

export interface GoogleCredentialResponse {
  credential: string
  select_by?: string
}

export interface GoogleButtonOptions {
  type?: 'standard' | 'icon'
  theme?: 'outline' | 'filled_blue' | 'filled_black'
  size?: 'large' | 'medium' | 'small'
  text?: 'signin_with' | 'signup_with' | 'continue_with' | 'signin'
  shape?: 'rectangular' | 'pill' | 'circle' | 'square'
  logo_alignment?: 'left' | 'center'
  width?: number
  locale?: string
}

export interface GoogleAccountsId {
  initialize(config: {
    client_id: string
    callback: (response: GoogleCredentialResponse) => void
    auto_select?: boolean
    cancel_on_tap_outside?: boolean
    ux_mode?: 'popup' | 'redirect'
    use_fedcm_for_prompt?: boolean
  }): void
  renderButton(parent: HTMLElement, options: GoogleButtonOptions): void
  prompt(): void
  cancel(): void
  disableAutoSelect(): void
}

declare global {
  interface Window {
    google?: { accounts?: { id?: GoogleAccountsId } }
  }
}

// ---- network (own fetcher so tests can stub it without touching api.ts) ----

type FetchLike = typeof fetch
let fetcher: FetchLike = (...args) => fetch(...args)

/** Test hook. */
export function setAuthFetcher(f: FetchLike): void {
  fetcher = f
}

async function call<T>(path: string, init: RequestInit): Promise<T> {
  let res: Response
  try {
    res = await fetcher(`/api${path}`, authInit({ ...init, headers: { 'Content-Type': 'application/json', ...(init.headers ?? {}) } }))
  } catch {
    throw new ApiError('network', null, null)
  }
  // A failed Google sign-in is a 401 too; it says nothing about a saved session.
  if (path !== '/auth/google') noteStatus(res.status)
  let body: unknown = null
  try {
    body = await res.json()
  } catch {
    body = null
  }
  if (!res.ok) {
    const err = parseError(res.status, body)
    // Sign-in errors carry a plain message meant for people; show it as is.
    const code = (body as { error?: { code?: string } } | null)?.error?.code
    if ((code === 'bad_token' || code === 'auth_disabled') && err.serverMessage) throw new Error(err.serverMessage)
    throw err
  }
  return body as T
}

/** Google client id from the server, or null when Google sign-in is off or unreachable. Never throws. */
export async function fetchAuthConfig(): Promise<string | null> {
  try {
    const cfg = await call<{ google_client_id?: unknown }>('/auth/config', { method: 'GET' })
    const id = cfg?.google_client_id
    return typeof id === 'string' && id.trim() ? id.trim() : null
  } catch {
    return null
  }
}

/** Sign in with a Google credential. The session token in the reply is saved; the user comes back without it. */
export async function signInWithGoogle(credential: string, language?: LangCode | null): Promise<GoogleUser> {
  const body = await call<GoogleUser & { token?: string }>('/auth/google', {
    method: 'POST',
    body: JSON.stringify(language ? { credential, language } : { credential }),
  })
  return keepToken(body)
}

export function updateUser(userId: Id, patch: { name?: string; language?: LangCode }): Promise<User> {
  return call<User>(`/users/${encodeURIComponent(String(userId))}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  })
}

/** Drop the Google-only fields before the user goes into app state and storage. */
export function toUser(u: GoogleUser | User): User {
  return { id: u.id, name: u.name, language: u.language, voice_id: u.voice_id ?? null }
}

// ---- script loading ----

let scriptPromise: Promise<GoogleAccountsId> | null = null

/** Loads the GIS script once. Rejects (and allows a retry later) if it fails or times out. */
export function loadGoogleIdentity(): Promise<GoogleAccountsId> {
  const ready = window.google?.accounts?.id
  if (ready) return Promise.resolve(ready)
  if (scriptPromise) return scriptPromise

  scriptPromise = new Promise<GoogleAccountsId>((resolve, reject) => {
    const script = document.createElement('script')
    script.src = GIS_SRC
    script.async = true
    script.defer = true
    const fail = (why: string) => {
      clearTimeout(timer)
      script.remove()
      scriptPromise = null
      reject(new Error(why))
    }
    const timer = setTimeout(() => fail('Google sign-in took too long to load'), SCRIPT_TIMEOUT_MS)
    script.onload = () => {
      clearTimeout(timer)
      const id = window.google?.accounts?.id
      if (id) resolve(id)
      else fail('Google sign-in did not start')
    }
    script.onerror = () => fail("Couldn't load Google sign-in")
    document.head.appendChild(script)
  })
  return scriptPromise
}
