import type { User } from './api'
import { isLangCode } from './languages'
import { clearSession, loadSession, updateSessionUser } from './session'
import { parseTheme, type Theme } from './theme'

const THEME_KEY = 'saath.theme'

function safeStorage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

/** The signed-in user, or null. A user saved without a session token counts as signed out. */
export function loadUser(): User | null {
  const u = loadSession()?.user
  if (u && isLangCode(u.language)) return { id: u.id, name: u.name, language: u.language, voice_id: u.voice_id ?? null }
  return null
}

/** Save changes to the signed-in user (the token stays). */
export function saveUser(user: User): void {
  updateSessionUser(user)
}

export function clearUser(): void {
  clearSession()
}

export function loadTheme(): Theme {
  return parseTheme(safeStorage()?.getItem(THEME_KEY))
}

export function saveTheme({ colour, mode }: Theme): void {
  safeStorage()?.setItem(THEME_KEY, `${colour}-${mode}`)
}

const GUIDE_KEY_PREFIX = 'saath.guideSeen.'

/** True once this user has finished or skipped the first-time guide on this device. */
export function hasSeenGuide(userId: User['id']): boolean {
  return safeStorage()?.getItem(GUIDE_KEY_PREFIX + String(userId)) === '1'
}

export function markGuideSeen(userId: User['id']): void {
  try {
    safeStorage()?.setItem(GUIDE_KEY_PREFIX + String(userId), '1')
  } catch {
    /* storage full or blocked: the guide may show again, which is harmless */
  }
}

const LIVE_KEY = 'saath.liveDefault'

/** Start calls in live mode (hands-free) once family joins. Off unless chosen in Settings. */
export function loadLivePref(): boolean {
  return safeStorage()?.getItem(LIVE_KEY) === '1'
}

export function saveLivePref(on: boolean): void {
  try {
    if (on) safeStorage()?.setItem(LIVE_KEY, '1')
    else safeStorage()?.removeItem(LIVE_KEY)
  } catch {
    /* storage blocked: the choice lasts for this visit only */
  }
}
