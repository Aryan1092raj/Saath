// @vitest-environment jsdom
import '../test/failOnConsole'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Welcome } from './Welcome'
import { GIS_SRC, setAuthFetcher, type GoogleAccountsId, type GoogleCredentialResponse } from '../lib/auth'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

let container: HTMLDivElement
let root: Root
let googleCallback: ((r: GoogleCredentialResponse) => void) | null
let gis: GoogleAccountsId

const flush = () => act(async () => new Promise((r) => setTimeout(r, 0)))

async function render(onDone = vi.fn(), onPair = vi.fn(async () => {})) {
  await act(async () => root.render(<Welcome invited={null} onDemo={async () => {}} onPair={onPair} onDone={onDone} />))
  await flush()
  await flush()
  return onDone
}

const button = (text: string) =>
  Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes(text))

beforeEach(() => {
  googleCallback = null
  // A stand-in for Google Identity Services, so the real script never loads.
  gis = {
    initialize: vi.fn((cfg) => {
      googleCallback = cfg.callback
    }),
    renderButton: vi.fn((el: HTMLElement) => {
      const b = document.createElement('div')
      b.className = 'fake-google-button'
      b.textContent = 'Continue with Google'
      el.appendChild(b)
    }),
    prompt: vi.fn(),
    cancel: vi.fn(),
    disableAutoSelect: vi.fn(),
  }
  window.google = { accounts: { id: gis } }
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  delete window.google
})

it('plays the real voice, then the Tamil line, when the first orb is tapped', async () => {
  const played: string[] = []
  const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(async function (this: HTMLMediaElement) {
    played.push(new URL(this.src).pathname)
    if (played.length === 1) queueMicrotask(() => this.onended?.(new Event('ended')))
  })
  const pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
  await render()
  const orbs = container.querySelectorAll<HTMLButtonElement>('.bridge button, button.bridge-orb')
  expect(orbs.length).toBeGreaterThan(0)
  await act(async () => orbs[0].click())
  await flush()
  expect(played).toEqual(['/hear/you-en.mp3', '/hear/you-ta.mp3'])
  play.mockRestore()
  pause.mockRestore()
})

describe('Welcome Google sign-in', () => {
  it('hides the Google button when the server has no client id', async () => {
    setAuthFetcher(async () => json(200, { google_client_id: null }))
    await render()
    expect(container.textContent).toContain('What does your family call you?')
    expect(container.querySelector('.gsi')).toBeNull()
    expect(container.textContent).not.toContain('or continue without an account')
    expect(gis.initialize).not.toHaveBeenCalled()
    expect(document.querySelector(`script[src="${GIS_SRC}"]`)).toBeNull()
  })

  it('hides the Google button when the config call fails', async () => {
    setAuthFetcher(async () => {
      throw new TypeError('offline')
    })
    await render()
    expect(container.querySelector('.gsi')).toBeNull()
    expect(container.querySelector('#name')).not.toBeNull()
  })

  it('shows the Google button when a client id is set and keeps the name form', async () => {
    setAuthFetcher(async () => json(200, { google_client_id: 'abc.apps.googleusercontent.com' }))
    await render()
    expect(container.querySelector('.fake-google-button')).not.toBeNull()
    expect(gis.initialize).toHaveBeenCalledWith(expect.objectContaining({ client_id: 'abc.apps.googleusercontent.com' }))
    expect(gis.renderButton).toHaveBeenCalledWith(
      expect.any(HTMLElement),
      expect.objectContaining({ theme: 'filled_black', shape: 'pill' }),
    )
    expect(container.textContent).toContain('or continue without an account')
    expect(container.querySelector('#name')).not.toBeNull()
    expect(document.querySelector(`script[src="${GIS_SRC}"]`)).toBeNull()
  })

  it('asks a new Google user for their language, saves it, and finishes', async () => {
    const calls: { url: string; method: string; body: unknown }[] = []
    setAuthFetcher(async (url, init) => {
      const u = String(url)
      calls.push({ url: u, method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) : null })
      if (u === '/api/auth/config') return json(200, { google_client_id: 'abc' })
      if (u === '/api/auth/google')
        return json(200, {
          id: 7,
          name: 'Asha',
          language: 'en-IN',
          voice_id: null,
          email: 'asha@example.com',
          picture: null,
          needs_language: true,
        })
      return json(200, { id: 7, name: 'Asha', language: 'ta-IN', voice_id: null })
    })
    const onDone = await render()

    await act(async () => googleCallback!({ credential: 'id-token' }))
    await flush()
    expect(container.textContent).toContain('Which language do you speak, Asha?')
    expect(container.textContent).toContain('Signed in as asha@example.com')

    const tamil = Array.from(container.querySelectorAll('[role="radio"]')).find((r) =>
      r.textContent?.includes('தமிழ்'),
    ) as HTMLButtonElement
    await act(async () => tamil.click())
    await act(async () => button('This is my language')!.click())
    await flush()

    expect(calls[1]).toEqual({ url: '/api/auth/google', method: 'POST', body: { credential: 'id-token' } })
    expect(calls[2]).toEqual({ url: '/api/users/7', method: 'PATCH', body: { language: 'ta-IN' } })
    expect(onDone).toHaveBeenCalledWith({ id: 7, name: 'Asha', language: 'ta-IN', voice_id: null })
  })

  it('goes straight on for a returning Google user', async () => {
    setAuthFetcher(async (url) =>
      String(url) === '/api/auth/config'
        ? json(200, { google_client_id: 'abc' })
        : json(200, {
            id: 3,
            name: 'Ravi',
            language: 'hi-IN',
            voice_id: 'v1',
            email: 'r@example.com',
            picture: null,
            needs_language: false,
          }),
    )
    const onDone = await render()
    await act(async () => googleCallback!({ credential: 'id-token' }))
    await flush()
    expect(onDone).toHaveBeenCalledWith({ id: 3, name: 'Ravi', language: 'hi-IN', voice_id: 'v1' })
  })

  it('shows the server message when Google sign-in is rejected', async () => {
    setAuthFetcher(async (url) =>
      String(url) === '/api/auth/config'
        ? json(200, { google_client_id: 'abc' })
        : json(401, { error: { code: 'bad_token', message: 'Google sign-in failed. Please try again.' } }),
    )
    const onDone = await render()
    await act(async () => googleCallback!({ credential: 'id-token' }))
    await flush()
    expect(container.textContent).toContain('Google sign-in failed. Please try again.')
    expect(onDone).not.toHaveBeenCalled()
  })
})

describe('Welcome landing and hero', () => {
  it('opens a two-person call from Welcome', async () => {
    const onPair = vi.fn(async () => {})
    setAuthFetcher(async () => json(200, { google_client_id: null }))
    await render(vi.fn(), onPair)
    expect(button('Be both people in a call')?.disabled).toBe(false)
    await act(async () => button('Be both people in a call')!.click())
    expect(onPair).toHaveBeenCalledOnce()
  })

  it('fills the page below the hero with how it works, languages, features and Sarvam products', async () => {
    setAuthFetcher(async () => json(200, { google_client_id: null }))
    await render()
    const text = container.textContent ?? ''
    expect(text).toContain('Three steps, every turn')
    expect(container.querySelectorAll('.how-step')).toHaveLength(3)
    // all 11 languages, once for screen readers (the marquee's copy is hidden)
    const pills = container.querySelectorAll('.marquee-track:not([aria-hidden]) .lang-pill')
    expect(pills).toHaveLength(11)
    for (const native of ['हिन्दी', 'বাংলা', 'தமிழ்', 'తెలుగు', 'ಕನ್ನಡ', 'മലയാളം', 'मराठी', 'ગુજરાતી', 'ਪੰਜਾਬੀ', 'ଓଡ଼ିଆ', 'English'])
      expect(pills[0].parentElement!.textContent).toContain(native)
    expect(container.querySelector('.marquee-track[aria-hidden="true"]')).not.toBeNull()
    expect(container.querySelectorAll('.feature')).toHaveLength(4)
    expect(text).toContain('consent')
    expect(text).not.toContain('Thirteen services on Sarvam')
    expect(text).toContain('Wishes in your voice')
    // no language radios outside the language step, so onboarding tests still find the right ones
    expect(container.querySelectorAll('[role="radio"]')).toHaveLength(0)
  })

  it('sends you back to the name field from the closing button', async () => {
    setAuthFetcher(async () => json(200, { google_client_id: null }))
    await render()
    const cta = button('Start with your name')!
    await act(async () => cta.click())
    expect(document.activeElement).toBe(container.querySelector('#name'))
  })

  it('plays the other direction when Nani’s orb is tapped', async () => {
    setAuthFetcher(async () => json(200, { google_client_id: null }))
    await render()
    const hero = container.querySelector('.welcome-hero')!
    expect(hero.textContent).toContain('Did you eat, Nani?')
    expect(hero.textContent).toContain('en-IN → ta-IN')
    const nani = container.querySelector<HTMLButtonElement>('button.bridge-hit.them')!
    expect(nani.getAttribute('aria-label')).toContain('Tamil to English')
    await act(async () => nani.click())
    expect(hero.textContent).toContain('I ate. Did you eat?')
    expect(hero.textContent).toContain('ta-IN → en-IN')
    expect(hero.textContent).toContain('Nani speaks')
    expect(container.querySelector('.hero-scene.played')).not.toBeNull()
    expect(hero.querySelector('[aria-live="polite"]')!.textContent).toContain('You hear: I ate. Did you eat?')
    await act(async () => container.querySelector<HTMLButtonElement>('button.bridge-hit.you')!.click())
    expect(hero.textContent).toContain('Did you eat, Nani?')
  })
})
