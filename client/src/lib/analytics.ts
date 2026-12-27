/**
 * Anonymous usage counts, kept on Saath's own server (backend/app/routes/events.py).
 *
 * Each event is just a name ("view:home", "call_ended"). Nothing about the person goes
 * with it: no user id, sign-in key, page address or device details, and nothing is kept
 * on this device except the opt-out choice. Nothing is sent at all when the browser asks
 * sites not to track (Do Not Track or Global Privacy Control) or the person turns it off
 * in the storage notice or in Settings.
 */

export const SCREEN_EVENTS = [
  'welcome', 'voice', 'guide', 'home', 'call', 'summary', 'notes', 'record-note', 'letters', 'care',
  'family', 'history', 'wishes', 'memory-book', 'settings', 'schedules', 'faq', 'privacy', 'terms', 'not-found',
  'family-time', 'chats', 'contacts', 'sarvam',
] as const
export const ACTION_EVENTS = [
  'signed_up', 'voice_set_up', 'call_started', 'call_ended', 'letter_sent', 'wish_sent', 'note_sent', 'app_error',
] as const

export type ScreenEvent = (typeof SCREEN_EVENTS)[number]
export type EventName = `view:${ScreenEvent}` | (typeof ACTION_EVENTS)[number]

const OPT_OUT_KEY = 'saath.analytics'
const ENDPOINT = '/api/events'

type Transport = (body: string) => void

function beacon(body: string): void {
  try {
    const blob = new Blob([body], { type: 'text/plain;charset=UTF-8' })
    if (typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function' && navigator.sendBeacon(ENDPOINT, blob)) return
    if (typeof fetch === 'function') {
      void fetch(ENDPOINT, { method: 'POST', body, keepalive: true, credentials: 'omit' }).catch(() => undefined)
    }
  } catch {
    /* counting is best effort: never let it break the app */
  }
}

// Tests count nothing unless they ask to (setTransport), so no test sends a stray request.
let transport: Transport | null = import.meta.env.MODE === 'test' ? null : beacon

/** For tests: where events go (null drops them). */
export function setTransport(t: Transport | null): void {
  transport = t
}

function storage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

/** True when the browser asks sites not to track: Do Not Track or Global Privacy Control. */
export function browserSaysNoTracking(): boolean {
  if (typeof navigator === 'undefined') return false
  const nav = navigator as Navigator & { globalPrivacyControl?: boolean; msDoNotTrack?: string }
  const win = typeof window === 'undefined' ? undefined : (window as Window & { doNotTrack?: string })
  return nav.globalPrivacyControl === true || nav.doNotTrack === '1' || nav.doNotTrack === 'yes' || win?.doNotTrack === '1' || nav.msDoNotTrack === '1'
}

/** The person's own choice on this device (on unless they turned it off). */
export function analyticsOptedOut(): boolean {
  return storage()?.getItem(OPT_OUT_KEY) === 'off'
}

// The choice for this visit too, in case storage is blocked.
let sessionOff = false

export function setAnalyticsOptOut(off: boolean): void {
  sessionOff = off
  try {
    if (off) storage()?.setItem(OPT_OUT_KEY, 'off')
    else storage()?.removeItem(OPT_OUT_KEY)
  } catch {
    /* storage blocked: the choice lasts for this visit only */
  }
}

export function analyticsEnabled(): boolean {
  return !sessionOff && !analyticsOptedOut() && !browserSaysNoTracking()
}

let lastView: string | null = null

/** Count one event. Repeated views of the same screen in a row count once. */
export function track(name: EventName): void {
  if (!transport || !analyticsEnabled()) return
  if (name.startsWith('view:')) {
    if (name === lastView) return
    lastView = name
  }
  transport(JSON.stringify({ name }))
}

/** For tests: forget the last screen view. */
export function resetTracking(): void {
  lastView = null
  sessionOff = false
}
