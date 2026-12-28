// @vitest-environment jsdom
import './test/failOnConsole'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from './App'
import { loadRest } from './screens/later'
import { setFetcher } from './lib/api'
import { setAccountFetcher } from './lib/accountApi'
import { setCareFetcher } from './lib/careApi'
import { setFamilyFetcher } from './lib/familyApi'
import { setShareFetcher } from './lib/shareApi'
import { setWishesFetcher } from './lib/wishesApi'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

class FakeSocket {
  static instances: FakeSocket[] = []
  onopen: (() => void) | null = null
  onmessage: ((e: { data: string }) => void) | null = null
  onclose: (() => void) | null = null
  onerror: (() => void) | null = null
  constructor(readonly url: string) {
    FakeSocket.instances.push(this)
  }
  close() {}
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

let container: HTMLDivElement
let root: Root

async function render() {
  await act(async () => {
    root.render(<App />)
  })
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0))
  })
}

function typeInto(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  setter.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

const button = (text: string) =>
  Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes(text)) as
    | HTMLButtonElement
    | undefined

beforeAll(async () => void (await loadRest()))

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  window.history.replaceState(null, '', '/')
  window.scrollTo = vi.fn() as unknown as typeof window.scrollTo
  window.matchMedia = vi.fn().mockReturnValue({ matches: false }) as unknown as typeof window.matchMedia
  vi.stubGlobal('WebSocket', FakeSocket)
  HTMLMediaElement.prototype.pause = vi.fn()
  FakeSocket.instances = []
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  setAccountFetcher(async () => json(200, {}))
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

describe('App', () => {
  it('opens an addressed screen for a saved sign-in and keeps one entry per screen', async () => {
    localStorage.setItem('saath.session', JSON.stringify({ user: { id: 1, name: 'Asha', language: 'en-IN', voice_id: null }, token: 't1' }))
    window.history.replaceState(null, '', '/settings')
    await render()
    expect(container.querySelector('.shell-settings')).not.toBeNull()
    expect(document.title).toBe('Settings · Saath')
    const length = window.history.length
    const settings = container.querySelector('.topbar button[aria-label="Settings"]') as HTMLButtonElement
    await act(async () => settings.click())
    expect(window.history.length).toBe(length)
    expect(window.location.pathname).toBe('/settings')
  })

  it('keeps addressed screen history state after navigation', async () => {
    localStorage.setItem('saath.session', JSON.stringify({ user: { id: 1, name: 'Asha', language: 'en-IN', voice_id: null }, token: 't1' }))
    window.history.replaceState(null, '', '/')
    await render()
    await act(async () => button('Letters')!.click())
    expect((window.history.state as { saathScreen?: { name: string } }).saathScreen?.name).toBe('letters')
    await act(async () => (container.querySelector('.section-tabs-back button') as HTMLButtonElement).click())
    expect(window.location.pathname).toBe('/')
    expect(container.querySelector('.shell-home')).not.toBeNull()
  })

  it.each(['/faq', '/privacy', '/terms', '/guide', '/sarvam'])('keeps a direct public address for signed-in users: %s', async (path) => {
    localStorage.setItem('saath.session', JSON.stringify({ user: { id: 1, name: 'Asha', language: 'en-IN', voice_id: null }, token: 't1' }))
    window.history.replaceState(null, '', path)
    await render()
    expect(window.location.pathname).toBe(path)
  })

  it('pushes addressed navigation and restores the screen on browser back and forward', async () => {
    localStorage.setItem('saath.session', JSON.stringify({ user: { id: 1, name: 'Asha', language: 'en-IN', voice_id: null }, token: 't1' }))
    window.history.replaceState(null, '', '/')
    await render()
    const family = Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Family') as HTMLButtonElement
    await act(async () => family.click())
    expect(window.location.pathname).toBe('/family')
    const contacts = Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Contacts') as HTMLButtonElement
    await act(async () => contacts.click())
    expect(window.location.pathname).toBe('/contacts')
    await act(async () => { window.history.back(); await new Promise((r) => setTimeout(r, 20)) })
    expect(window.location.pathname).toBe('/family')
    expect(container.querySelector('.shell-family')).not.toBeNull()
    await act(async () => { window.history.forward(); await new Promise((r) => setTimeout(r, 20)) })
    expect(window.location.pathname).toBe('/contacts')
    expect(container.querySelector('.shell-contacts')).not.toBeNull()
  })

  it('returns from the recording page to Voice notes on browser back', async () => {
    localStorage.setItem('saath.session', JSON.stringify({ user: { id: 1, name: 'Asha', language: 'en-IN', voice_id: null }, token: 't1' }))
    setFamilyFetcher(async (url) => json(200, String(url).includes('/family')
      ? { family: [{ user: { id: 2, name: 'Nani', language: 'ta-IN' } }] }
      : { inbox: [], sent: [], unread: 0 }))
    window.history.replaceState(null, '', '/voice-notes')
    await render()
    await act(async () => { await new Promise((r) => setTimeout(r, 20)) })
    await act(async () => (container.querySelector('.notes-family-row') as HTMLButtonElement).click())
    expect(container.querySelector('.shell-record-note')).not.toBeNull()
    await act(async () => { window.history.back(); await new Promise((r) => setTimeout(r, 20)) })
    expect(window.location.pathname).toBe('/voice-notes')
    expect(container.querySelector('.shell-notes')).not.toBeNull()
  })

  it('keeps a requested address through sign-in and onboarding', async () => {
    window.history.replaceState(null, '', '/settings')
    setFetcher(async () => json(200, { id: 11, name: 'Asha', language: 'en-IN', voice_id: null, token: 'tok-11' }))
    await render()
    expect(container.textContent).toContain('Talk to family in')
    await act(async () => typeInto(container.querySelector('#name') as HTMLInputElement, 'Asha'))
    await act(async () => button('Continue')!.click())
    const english = Array.from(container.querySelectorAll('[role="radio"]')).find((r) => r.textContent?.includes('English')) as HTMLButtonElement
    await act(async () => english.click())
    await act(async () => button('This is my language')!.click())
    await act(async () => new Promise((r) => setTimeout(r, 0)))
    await act(async () => button('Skip, use a standard voice')!.click())
    await act(async () => button('Skip')!.click())
    expect(container.querySelector('.shell-settings')).not.toBeNull()
    expect(window.location.pathname).toBe('/settings')
  })

  it('?room wins over an addressed screen', async () => {
    localStorage.setItem('saath.session', JSON.stringify({ user: { id: 1, name: 'Asha', language: 'en-IN', voice_id: null }, token: 't1' }))
    window.history.replaceState(null, '', '/settings?room=ABC234')
    setFetcher(async (url) => String(url).includes('/join')
      ? json(200, { code: 'ABC234', users: [], turns: [] })
      : json(200, []))
    await render()
    expect(container.querySelector('.shell-call')).not.toBeNull()
    expect(window.location.search).toBe('?room=ABC234')
  })

  it('does not loop when browser Back follows the in-app Back button', async () => {
    localStorage.setItem('saath.session', JSON.stringify({ user: { id: 1, name: 'Asha', language: 'en-IN', voice_id: null }, token: 't1' }))
    window.history.replaceState(null, '', '/')
    await render()
    await act(async () => button('Letters')!.click())
    expect(window.location.pathname).toBe('/letters')
    await act(async () => (container.querySelector('.section-tabs-back button') as HTMLButtonElement).click())
    await act(async () => new Promise((r) => setTimeout(r, 20)))
    expect(window.location.pathname).toBe('/')
    expect(container.querySelector('main')?.className).toBe('shell shell-home')
    await act(async () => window.dispatchEvent(new PopStateEvent('popstate')))
    expect(container.querySelector('main')?.className).toBe('shell shell-home')
    expect(window.location.pathname).toBe('/')
  })

  it('clears a private address when signing out', async () => {
    localStorage.setItem('saath.session', JSON.stringify({ user: { id: 1, name: 'Asha', language: 'en-IN', voice_id: null }, token: 't1' }))
    window.history.replaceState(null, '', '/settings')
    await render()
    await act(async () => button('Sign out')!.click())
    expect(container.textContent).toContain('Talk to family in')
    expect(window.location.pathname).toBe('/')
  })

  it('keeps the call and room address when browser Back is pressed during a call', async () => {
    localStorage.setItem('saath.session', JSON.stringify({ user: { id: 1, name: 'Asha', language: 'en-IN', voice_id: null }, token: 't1' }))
    window.history.replaceState(null, '', '/settings')
    window.history.pushState({}, '', '/?room=ABC234')
    await render()
    expect(container.querySelector('.shell-call')).not.toBeNull()
    await act(async () => { window.history.back(); await new Promise((r) => setTimeout(r, 20)); window.dispatchEvent(new PopStateEvent('popstate')) })
    expect(container.querySelector('.shell-call')).not.toBeNull()
    expect(window.location.search).toBe('?room=ABC234')
  })

  it('onboards a new user and moves to voice setup', async () => {
    const calls: { url: string; body: unknown }[] = []
    const auth: (string | undefined)[] = []
    setFetcher(async (url, init) => {
      calls.push({ url: String(url), body: init?.body ? JSON.parse(String(init.body)) : null })
      auth.push((init?.headers as Record<string, string> | undefined)?.Authorization)
      return json(200, { id: 11, name: 'Asha', language: 'ta-IN', voice_id: null, token: 'tok-11' })
    })
    await render()
    expect(container.textContent).toContain('Talk to family in')

    await act(async () => typeInto(container.querySelector('#name') as HTMLInputElement, 'Asha'))
    await act(async () => button('Continue')!.click())

    const radios = container.querySelectorAll('[role="radio"]')
    expect(radios).toHaveLength(11)
    const tamil = Array.from(radios).find((r) => r.textContent?.includes('தமிழ்')) as HTMLButtonElement
    await act(async () => tamil.click())
    expect(tamil.getAttribute('aria-checked')).toBe('true')

    await act(async () => button('This is my language')!.click())
    await act(async () => new Promise((r) => setTimeout(r, 0)))

    expect(calls[0]).toEqual({ url: '/api/users', body: { name: 'Asha', language: 'ta-IN' } })
    // The new session is kept: the user and their token, under one key.
    expect(JSON.parse(localStorage.getItem('saath.session')!)).toEqual({
      user: { id: 11, name: 'Asha', language: 'ta-IN', voice_id: null },
      token: 'tok-11',
    })
    expect(auth[0]).toBeUndefined() // making the account needs no token
    expect(localStorage.getItem('saath.user')).toBeNull()
    expect(container.textContent).toContain('So they hear')
    expect(button('Save my voice')).toBeUndefined() // only after a recording
  })

  it('opens the demo as a translated call with Dost, and a retry keeps the same guest', async () => {
    const calls: { url: string; body: unknown }[] = []
    let roomFails = true
    const guest = { id: 11, name: 'Guest', language: 'en-IN', voice_id: null }
    setFetcher(async (url, init) => {
      const path = String(url)
      calls.push({ url: path, body: typeof init?.body === 'string' ? JSON.parse(init.body) : null })
      if (path === '/api/users') return json(200, { ...guest, token: 'tok-11' })
      if (path === '/api/rooms' && roomFails) {
        roomFails = false
        return json(502, { error: { code: 'upstream_error', message: 'Try again' } })
      }
      return json(200, { code: 'ABC123', host_user_id: 11, status: 'active', users: [guest], online: [11], turns: [] })
    })
    await render()
    await act(async () => button('Try a demo call')!.click())
    await act(async () => new Promise((r) => setTimeout(r, 0)))
    expect(container.querySelector('[role="alert"]')).not.toBeNull()
    await act(async () => button('Try a demo call')!.click())
    await act(async () => new Promise((r) => setTimeout(r, 0)))
    expect(calls.filter((c) => c.url === '/api/users')).toEqual([{ url: '/api/users', body: { name: 'Guest', language: 'en-IN' } }])

    await act(async () => button('Join with audio')!.click())
    await act(async () => new Promise((r) => setTimeout(r, 0)))
    expect(calls.find((c) => c.url.endsWith('/companion'))?.body).toEqual({ language: 'hi-IN' })
  })

  it('opens a contact link on the save form and asks once', async () => {
    window.history.replaceState(null, '', '/?contact=abcdefghij12')
    localStorage.setItem('saath.session', JSON.stringify({ user: { id: 1, name: 'Asha', language: 'en-IN', voice_id: null }, token: 't1' }))
    const calls: { url: string; body: unknown }[] = []
    const nani = { id: 2, name: 'Nani', language: 'ta-IN' }
    setFetcher(async (url, init) => {
      const path = String(url)
      calls.push({ url: `${init?.method ?? 'GET'} ${path}`, body: typeof init?.body === 'string' ? JSON.parse(init.body) : null })
      if (path === '/api/contact-link') return json(200, { code: 'mine-mine-mine' })
      if (path === '/api/contact-link/abcdefghij12') return json(200, { user: nani, state: init?.method === 'POST' ? 'waiting' : 'new' })
      if (path === '/api/contact-requests') return json(200, { incoming: [], outgoing: [] })
      return json(200, { family: [] })
    })
    await render()
    await act(async () => new Promise((r) => setTimeout(r, 0)))
    expect(container.textContent).toContain('Add Nani')
    await act(async () => button('Nani')!.click())
    await act(async () => button('Send request')!.click())
    await act(async () => new Promise((r) => setTimeout(r, 0)))
    expect(calls.filter((c) => c.url.endsWith('/abcdefghij12'))).toEqual([
      { url: 'GET /api/contact-link/abcdefghij12', body: null },
      { url: 'POST /api/contact-link/abcdefghij12', body: { nickname: 'Nani' } },
    ])
    expect(container.textContent).toContain('Request sent. Nani joins your contacts once they accept.')
    expect(window.location.search).toBe('')
  })

  it('opens a shared room link straight into the call', async () => {
    localStorage.setItem('saath.session', JSON.stringify({ user: { id: 1, name: 'Asha', language: 'en-IN', voice_id: 'v1' }, token: 't1' }))
    window.history.replaceState(null, '', '/?room=abc123')
    const urls: string[] = []
    setFetcher(async (url) => {
      urls.push(String(url))
      if (String(url).includes('/join'))
        return json(200, {
          code: 'ABC123',
          users: [
            { id: 1, name: 'Asha', language: 'en-IN', voice_id: 'v1' },
            { id: 2, name: 'Nani', language: 'ta-IN', voice_id: null },
          ],
          turns: [],
        })
      return json(200, { starters: [] })
    })
    await render()
    expect(urls).toContain('/api/rooms/ABC123/join')
    expect(container.textContent).toContain('You & Nani')
    expect(container.textContent).toContain('Ready to talk?')
    expect(FakeSocket.instances.at(-1)?.url).toMatch(/\/ws\/rooms\/ABC123\?user_id=1&token=t1$/)

    // No WebGL in jsdom, so the call room shows the CSS orb, idle until something happens.
    const orb = () => container.querySelector('.orb-stage .orb')
    expect(orb()?.getAttribute('data-mode')).toBe('idle')
    expect(container.querySelector('.orb-stage .orb-fallback')).not.toBeNull()
    expect(container.querySelector('canvas')).toBeNull()

    // While the other person's turn is being translated the orb swirls.
    await act(async () => {
      FakeSocket.instances.at(-1)!.onmessage?.({ data: JSON.stringify({ type: 'processing', user_id: 2 }) })
    })
    expect(orb()?.getAttribute('data-mode')).toBe('thinking')

    // A pushed turn shows up in the feed.
    await act(async () => {
      FakeSocket.instances.at(-1)!.onmessage?.({
        data: JSON.stringify({
          type: 'turn',
          turn: {
            id: 9,
            speaker_id: 2,
            listener_id: 1,
            source_language: 'ta-IN',
            target_language: 'en-IN',
            transcript: 'சாப்பிட்டியா?',
            translation: 'Did you eat?',
            audio_url: '/api/audio/9.wav',
            voice: 'cloned',
            timings_ms: { stt: 820, translate: 140, tts: 1300 },
          },
        }),
      })
    })
    expect(container.textContent).toContain('Did you eat?')
    expect(container.querySelector('.timings')?.textContent).toBe('heard 820 ms · translated 140 ms · spoken 1.3 s')
  })

  it('shows a friendly message for a bad room code', async () => {
    localStorage.setItem('saath.session', JSON.stringify({ user: { id: 1, name: 'Asha', language: 'en-IN', voice_id: null }, token: 't1' }))
    window.history.replaceState(null, '', '/?room=ZZZZZZ')
    setFetcher(async (url) =>
      String(url).includes('/join')
        ? json(404, { error: { code: 'not_found', message: 'no room' } })
        : json(200, []),
    )
    await render()
    expect(container.textContent).toContain("Couldn't open call ZZZZZZ")
    expect(container.textContent).toContain('Check the code')
  })
  it('asks someone saved before sessions to sign in again', async () => {
    localStorage.setItem('saath.user', JSON.stringify({ id: 1, name: 'Asha', language: 'en-IN', voice_id: null }))
    setFetcher(async () => json(200, {}))
    await render()
    expect(container.textContent).toContain('Please sign in again to carry on')
    expect(container.textContent).toContain('What does your family call you?')
    expect(localStorage.getItem('saath.user')).toBeNull()
  })

  it('goes back to Welcome when the server says the sign-in is gone', async () => {
    localStorage.setItem('saath.session', JSON.stringify({ user: { id: 1, name: 'Asha', language: 'en-IN', voice_id: null }, token: 'old' }))
    const auth: (string | undefined)[] = []
    setAccountFetcher(async (_url, init) => {
      auth.push((init?.headers as Record<string, string> | undefined)?.Authorization)
      return json(401, { error: { code: 'unauthenticated', message: 'Please sign in again' } })
    })
    await render()
    await act(async () => new Promise((r) => setTimeout(r, 0)))
    expect(auth[0]).toBe('Bearer old')
    expect(container.textContent).toContain('Please sign in again.')
    expect(container.textContent).toContain('What does your family call you?')
    expect(localStorage.getItem('saath.session')).toBeNull()
  })

  it('shows the tour of Home after the guide is finished, not after it is skipped', async () => {
    localStorage.setItem('saath.session', JSON.stringify({ user: { id: 1, name: 'Asha', language: 'en-IN', voice_id: null }, token: 't1' }))
    setFetcher(async () => json(200, {}))
    // jsdom has no layout, and the tour leaves out controls it can't see.
    Element.prototype.scrollIntoView = vi.fn()
    const rects = vi.spyOn(Element.prototype, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList)
    const tour = () => container.querySelector('.tour')
    const openGuide = async () => {
      window.history.replaceState(null, '', '/#guide')
      await act(async () => void window.dispatchEvent(new Event('hashchange')))
    }
    await render()
    expect(tour()).toBeNull()

    await openGuide()
    await act(async () => (container.querySelector('.guide-skip') as HTMLButtonElement).click())
    expect(tour()).toBeNull()

    await openGuide()
    for (let i = 0; i < 20 && container.querySelector('.guide-skip'); i++)
      await act(async () => (container.querySelector('.guide .btn-primary') as HTMLButtonElement).click())
    expect(tour()?.textContent).toContain('Start a call')
    rects.mockRestore()
  })

  it('opens Settings from the top bar', async () => {
    localStorage.setItem('saath.session', JSON.stringify({ user: { id: 1, name: 'Asha', language: 'en-IN', voice_id: null }, token: 't1' }))
    setFetcher(async () => json(200, {}))
    await render()
    const link = container.querySelector('.topbar button[aria-label="Settings"]') as HTMLButtonElement
    // A gear with no word, and not repeated in More or the phone menu.
    expect(link.textContent).toBe('')
    expect(container.querySelector('.site-nav')?.textContent).not.toContain('Settings')
    expect(link.hasAttribute('aria-current')).toBe(false)
    await act(async () => link.click())
    await act(async () => new Promise((r) => setTimeout(r, 0)))
    expect(container.textContent).toContain('Delete my account')
    expect(link.getAttribute('aria-current')).toBe('page')
  })
})

type Fetch = typeof fetch
const everywhere = (f: Fetch) => {
  for (const set of [setFetcher, setAccountFetcher, setCareFetcher, setFamilyFetcher, setShareFetcher, setWishesFetcher]) set(f)
}

describe('App navigation', () => {
  afterEach(() => everywhere((...args) => fetch(...args)))

  const NANI = { id: 2, name: 'Nani', language: 'ta-IN', voice_id: null }
  const ASHA = { id: 1, name: 'Asha', language: 'en-IN', voice_id: 'v1' }
  const room = (code: string) => ({ code, users: [ASHA, NANI], turns: [], online: [1, 2] })
  const familyBody = {
    family: [
      {
        user: NANI, nickname: null, display_name: 'Nani', last_call_at: '2026-12-22T10:00:00+00:00',
        days_since_last_call: 1, call_count: 1, last_room_code: 'ABC123', starters: [], unread_notes: 0,
      },
    ],
  }
  const signIn = (language = 'en-IN') =>
    localStorage.setItem('saath.session', JSON.stringify({ user: { ...ASHA, language }, token: 't1' }))
  const settle = () => act(async () => new Promise((r) => setTimeout(r, 0)))

  /** Into call ABC123, then the server ends it with a memory, landing on the summary. */
  async function endCallWithNani(extra: (url: string, init?: RequestInit) => Response | null = () => null) {
    signIn()
    window.history.replaceState(null, '', '/?room=ABC123')
    const calls: string[] = []
    everywhere(async (url, init) => {
      const u = String(url)
      calls.push(`${init?.method ?? 'GET'} ${u}`)
      const hit = extra(u, init)
      if (hit) return hit
      const joined = u.match(/\/api\/rooms\/(\w+)\/join$/)
      if (joined) return json(200, room(joined[1]))
      if (/\/family(\?|$)/.test(u)) return json(200, familyBody)
      if (/\/letters(\?|$)/.test(u)) return json(200, { inbox: [], sent: [], unread: 0 })
      return json(200, { starters: [] })
    })
    await render()
    await act(async () => {
      FakeSocket.instances.at(-1)!.onmessage?.({
        data: JSON.stringify({ type: 'ended', summary: 'Nani talked about her knee.', follow_ups: ['How is the knee?'], mood: 'warm' }),
      })
    })
    await settle()
    return calls
  }

  it('calls the same person again from the summary with a fresh room', async () => {
    const calls = await endCallWithNani((u, init) => (u === '/api/rooms' && init?.method === 'POST' ? json(200, { code: 'NEW234' }) : null))
    const again = button('Call Nani again')
    expect(again).toBeDefined()
    expect(button('Start another call')).toBeUndefined()
    await act(async () => again!.click())
    await settle()
    expect(calls).toContain('POST /api/rooms')
    expect(calls).toContain('POST /api/rooms/NEW234/join')
    expect(window.location.search).toBe('?room=NEW234')
  })

  it('says so when a new call cannot be opened', async () => {
    await endCallWithNani((u, init) =>
      u === '/api/rooms' && init?.method === 'POST' ? json(429, { error: { code: 'rate_limited', message: 'slow down' } }) : null,
    )
    await act(async () => button('Call Nani again')!.click())
    await settle()
    expect(container.querySelector('[role="alert"]')?.textContent).toMatch(/wait a few seconds/i)
    expect(button('Call Nani again')?.disabled).toBe(false)
  })

  it('opens a letter to the same person from the summary', async () => {
    await endCallWithNani()
    await act(async () => button('Write Nani a letter')!.click())
    await settle()
    const write = container.querySelector('#letters-tab-write')
    expect(write?.getAttribute('aria-selected')).toBe('true')
    expect(container.querySelector('.letter-write-head')?.textContent).toContain('To Nani')
  })

  it('goes back from a voice note to the screen it was started on', async () => {
    signIn()
    everywhere(async (url) => {
      const u = String(url)
      if (/\/family(\?|$)/.test(u)) return json(200, familyBody)
      if (u.includes('/streak'))
        return json(200, {
          current_weeks: 1, best_weeks: 1, called_this_week: true, at_risk: false, total_calls: 1, history: [],
          nudges: [{ user: NANI, display_name: 'Nani', days_since_last_call: 9, starters: [] }],
        })
      if (u.includes('/notes')) return json(200, { inbox: [], sent: [], unread: 0 })
      return json(200, {})
    })
    await render()
    await settle()
    const noteBtn = Array.from(container.querySelectorAll('.home-nudges button')).find((b) => /note/i.test(b.textContent ?? '')) as
      | HTMLButtonElement
      | undefined
    expect(noteBtn).toBeDefined()
    await act(async () => noteBtn!.click())
    await settle()
    const back = container.querySelector('button[aria-label="Back"]') as HTMLButtonElement
    expect(container.querySelectorAll('.back-button')).toHaveLength(1)
    expect(back.closest('.page-head-title-row')).not.toBeNull()
    await act(async () => back.click())
    await settle()
    expect(container.querySelector('.home-nudges')).not.toBeNull()
  })
})
