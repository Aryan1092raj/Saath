// @vitest-environment jsdom
import './test/failOnConsole'
import { allowConsole } from './test/failOnConsole'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { beforeAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import eventsPy from '../../backend/app/routes/events.py?raw'
import { App } from './App'
import { loadRest } from './screens/later'
import { SARVAM_PRODUCTS } from './screens/WelcomeLanding'
import { setFetcher } from './lib/api'
import { setAccountFetcher } from './lib/accountApi'
import {
  ACTION_EVENTS,
  SCREEN_EVENTS,
  analyticsEnabled,
  resetTracking,
  setAnalyticsOptOut,
  setTransport,
  track,
} from './lib/analytics'
import { ErrorBoundary, newErrorId } from './components/ErrorBoundary'
import { StorageNotice } from './components/StorageNotice'
import { OfflineBanner } from './components/OfflineBanner'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

class FakeSocket {
  onopen: (() => void) | null = null
  onmessage: ((e: { data: string }) => void) | null = null
  onclose: (() => void) | null = null
  onerror: (() => void) | null = null
  constructor(readonly url: string) {}
  close() {}
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

let container: HTMLDivElement
let root: Root
let sent: string[]

async function mount(node: React.ReactNode) {
  await act(async () => root.render(node))
  await act(async () => new Promise((r) => setTimeout(r, 0)))
}

const visibleButton = (text: string) =>
  Array.from(container.querySelectorAll('button')).find(
    (b) => b.textContent?.trim().includes(text) && !b.closest('[hidden]'),
  ) as HTMLButtonElement | undefined

const signIn = () =>
  localStorage.setItem('saath.session', JSON.stringify({ user: { id: 3, name: 'Asha', language: 'en-IN', voice_id: null }, token: 't3' }))

function setNavigator(props: Record<string, unknown>) {
  for (const [k, v] of Object.entries(props)) Object.defineProperty(navigator, k, { value: v, configurable: true })
}

beforeAll(async () => void (await loadRest()))

beforeEach(() => {
  localStorage.clear()
  window.history.replaceState(null, '', '/')
  document.title = ''
  window.scrollTo = vi.fn() as unknown as typeof window.scrollTo
  window.matchMedia = vi.fn().mockReturnValue({ matches: false }) as unknown as typeof window.matchMedia
  vi.stubGlobal('WebSocket', FakeSocket)
  HTMLMediaElement.prototype.pause = vi.fn()
  setNavigator({ doNotTrack: null, globalPrivacyControl: undefined, onLine: true })
  sent = []
  resetTracking()
  setTransport((body) => sent.push(JSON.parse(body).name))
  setFetcher(async (url) => (String(url).endsWith('/calls') ? json(200, []) : json(200, { starters: [] })))
  setAccountFetcher(async () => json(200, { id: 3, name: 'Asha', language: 'en-IN', voice_id: null }))
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
  setTransport(null)
})

describe('page not found', () => {
  it('shows for an unknown path and goes home from there', async () => {
    window.history.replaceState(null, '', '/no/such/page')
    await mount(<App />)
    expect(container.textContent).toContain('This page isn’t here')
    expect(container.textContent).toContain('/no/such/page')
    expect(document.title).toBe('Page not found · Saath')
    expect(sent).toContain('view:not-found')
    // The welcome screen stays mounted underneath, hidden.
    expect(container.querySelector('.lost')).not.toBeNull()

    await act(async () => visibleButton('Go to Saath home')!.click())
    expect(window.location.pathname).toBe('/')
    expect(container.querySelector('.lost')).toBeNull()
    expect(container.textContent).toContain('Talk to family in')
  })

  it('leaves the 404 when the person moves anywhere in the app', async () => {
    signIn()
    window.history.replaceState(null, '', '/old-link')
    await mount(<App />)
    expect(container.querySelector('.lost')).not.toBeNull()
    const letters = Array.from(container.querySelectorAll('.topnav-link')).find((b) => b.textContent === 'Letters') as HTMLButtonElement
    await act(async () => letters.click())
    expect(container.querySelector('.lost')).toBeNull()
    expect(window.location.pathname).toBe('/letters')
  })

  it('never hides a call link', async () => {
    signIn()
    window.history.replaceState(null, '', '/nope?room=ABC234')
    setFetcher(async (url) =>
      String(url).includes('/join')
        ? json(200, { code: 'ABC234', users: [{ id: 3, name: 'Asha', language: 'en-IN', voice_id: null }], turns: [] })
        : json(200, []),
    )
    await mount(<App />)
    expect(container.querySelector('.lost')).toBeNull()
    expect(container.textContent).toContain('Ready to talk?')
  })
})

describe('privacy and terms', () => {
  it('opens the Sarvam page directly while signed out', async () => {
    window.history.replaceState(null, '', '/sarvam')
    await mount(<App />)
    expect(container.querySelector('.sarvam-page h1')?.textContent).toBe('How Saath uses Sarvam')
    const shown = Array.from(container.querySelectorAll('.sarvam-list li strong')).map((el) => el.textContent)
    expect([...shown].sort()).toEqual(SARVAM_PRODUCTS.map((p) => p.name).sort())
    expect(document.title).toBe('How Saath uses Sarvam · Saath')
  })

  it('open from a shared path, say they are drafts, and close to the app', async () => {
    window.history.replaceState(null, '', '/privacy')
    await mount(<App />)
    expect(container.querySelector('.legal h1')?.textContent).toBe('Privacy policy')
    expect(container.textContent).toContain('Saath is a hackathon project.')
    expect(document.title).toBe('Privacy policy · Saath')

    await act(async () => visibleButton('Read the terms')!.click())
    expect(container.querySelector('.legal h1')?.textContent).toBe('Terms of use')
    expect(window.location.hash).toBe('#terms')

    await act(async () => visibleButton('Back')!.click())
    await act(async () => new Promise((r) => setTimeout(r, 0)))
    // Terms was opened from Privacy: closing it goes to the app, not back to Privacy.
    expect(window.location.pathname).toBe('/')
    expect(container.querySelector('.legal')).toBeNull()
  })

  it('are linked from the footer on every screen', async () => {
    signIn()
    await mount(<App />)
    const footer = container.querySelector('footer')!
    const terms = Array.from(footer.querySelectorAll('button')).find((b) => b.textContent === 'Terms')!
    await act(async () => terms.click())
    expect(window.location.hash).toBe('#terms')
    expect(container.querySelector('.legal h1')?.textContent).toBe('Terms of use')
    expect(container.querySelector('.home')?.closest('[hidden]')).not.toBeNull()
    const sarvam = Array.from(container.querySelectorAll<HTMLButtonElement>('footer button')).find((b) => b.textContent === 'How Saath uses Sarvam')!
    await act(async () => sarvam.click())
    expect(window.location.hash).toBe('#sarvam')
    expect(container.querySelector('.sarvam-page h1')?.textContent).toBe('How Saath uses Sarvam')
  })
})

describe('titles, skip link and screen counts', () => {
  it('names the tab after the screen and counts each view once', async () => {
    signIn()
    await mount(<App />)
    expect(document.title).toBe('Home · Saath')
    const settings = container.querySelector('.settings-btn') as HTMLButtonElement
    await act(async () => settings.click())
    await act(async () => new Promise((r) => setTimeout(r, 0)))
    expect(document.title).toBe('Settings · Saath')
    expect(sent.filter((n) => n === 'view:home')).toHaveLength(1)
    expect(sent).toContain('view:settings')
  })

  it('skips to the main content without touching the address', async () => {
    await mount(<App />)
    const skip = container.querySelector<HTMLAnchorElement>('a.skip-link')!
    expect(skip.textContent).toBe('Skip to content')
    expect(container.firstElementChild?.firstElementChild).toBe(skip) // first thing a Tab reaches
    await act(async () => skip.click())
    expect(document.activeElement?.id).toBe('main')
    expect(window.location.hash).toBe('')
  })

  it('gives every visible button a name', async () => {
    signIn()
    await mount(<App />)
    for (const b of Array.from(container.querySelectorAll('button')).filter((x) => !x.closest('[hidden]'))) {
      const name = (b.getAttribute('aria-label') || b.textContent || b.getAttribute('title') || '').trim()
      expect(name, b.outerHTML.slice(0, 120)).not.toBe('')
    }
  })
})

describe('analytics', () => {
  it('uses the same event names as the server', () => {
    const names = [...SCREEN_EVENTS.map((s) => `view:${s}`), ...ACTION_EVENTS]
    const screens = eventsPy.split('SCREENS = (')[1].split(')')[0]
    const actions = eventsPy.split('ACTIONS = (')[1].split(')')[0]
    const server = [...[...screens.matchAll(/"([^"]+)"/g)].map((m) => `view:${m[1]}`), ...[...actions.matchAll(/"([^"]+)"/g)].map((m) => m[1])]
    expect(server.sort()).toEqual(names.sort())
  })

  it('sends only the event name', () => {
    const bodies: string[] = []
    setTransport((b) => bodies.push(b))
    track('letter_sent')
    expect(bodies).toEqual(['{"name":"letter_sent"}'])
  })

  it('sends nothing after opting out, or when the browser asks not to track', () => {
    setAnalyticsOptOut(true)
    expect(localStorage.getItem('saath.analytics')).toBe('off')
    track('call_ended')
    setAnalyticsOptOut(false)
    expect(localStorage.getItem('saath.analytics')).toBeNull()

    setNavigator({ doNotTrack: '1' })
    expect(analyticsEnabled()).toBe(false)
    track('call_ended')
    setNavigator({ doNotTrack: null, globalPrivacyControl: true })
    track('call_ended')
    expect(sent).toEqual([])

    setNavigator({ globalPrivacyControl: undefined })
    track('call_ended')
    expect(sent).toEqual(['call_ended'])
  })
})

describe('storage notice', () => {
  it('can be dismissed for good and turns counting off', async () => {
    const onOpenPrivacy = vi.fn()
    await mount(<StorageNotice onOpenPrivacy={onOpenPrivacy} />)
    expect(container.textContent).toContain('Saath stores your sign-in on this device.')
    expect(container.textContent).toContain('No ad or tracking cookies.')

    const box = container.querySelector<HTMLInputElement>('input[type="checkbox"]')!
    expect(box.checked).toBe(true)
    await act(async () => box.click())
    expect(localStorage.getItem('saath.analytics')).toBe('off')

    await act(async () => visibleButton('Privacy policy')!.click())
    expect(onOpenPrivacy).toHaveBeenCalled()

    await act(async () => visibleButton('Got it')!.click())
    expect(container.querySelector('.storage-notice')).toBeNull()
    expect(localStorage.getItem('saath.storageNotice')).toBe('1')

    act(() => root.unmount())
    root = createRoot(container)
    await mount(<StorageNotice onOpenPrivacy={onOpenPrivacy} />)
    expect(container.querySelector('.storage-notice')).toBeNull()
  })

  it('offers no switch when the browser already asks not to track', async () => {
    setNavigator({ globalPrivacyControl: true })
    await mount(<StorageNotice onOpenPrivacy={() => undefined} />)
    expect(container.querySelector('input[type="checkbox"]')).toBeNull()
    expect(container.textContent).toContain('Saath counts nothing')
  })
})

describe('offline banner', () => {
  it('shows while the device is offline', async () => {
    await mount(<OfflineBanner />)
    expect(container.textContent).toBe('')
    setNavigator({ onLine: false })
    await act(async () => window.dispatchEvent(new Event('offline')))
    expect(container.textContent).toContain('You’re offline')
    setNavigator({ onLine: true })
    await act(async () => window.dispatchEvent(new Event('online')))
    expect(container.textContent).toBe('')
  })
})

describe('error boundary', () => {
  function Boom(): never {
    throw new Error('kaboom secret details')
  }

  it('shows a friendly page with an error code and no details', async () => {
    allowConsole(/kaboom|Saath error|error occurred|The above error/i)
    const onReload = vi.fn()
    await mount(
      <ErrorBoundary onReload={onReload}>
        <Boom />
      </ErrorBoundary>,
    )
    expect(container.textContent).toContain('Something broke')
    expect(container.textContent).not.toContain('kaboom')
    const code = container.querySelector('.crash-id strong')?.textContent ?? ''
    expect(code).toMatch(/^[0-9A-F]{8}$/)
    expect(sent).toContain('app_error')
    await act(async () => visibleButton('Reload Saath')!.click())
    expect(onReload).toHaveBeenCalled()
  })

  it('renders children when nothing throws', async () => {
    await mount(
      <ErrorBoundary>
        <p>fine</p>
      </ErrorBoundary>,
    )
    expect(container.textContent).toBe('fine')
  })

  it('makes short readable codes', () => {
    expect(newErrorId()).toMatch(/^[0-9A-F]{8}$/)
    expect(newErrorId()).not.toBe(newErrorId())
  })
})
