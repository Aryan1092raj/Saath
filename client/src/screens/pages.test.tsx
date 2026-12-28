// @vitest-environment jsdom
import '../test/failOnConsole'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { beforeAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from '../App'
import { loadRest } from './later'
import { setFetcher } from '../lib/api'
import { hasSeenGuide, markGuideSeen } from '../lib/storage'
import { Faq } from './Faq'
import { Guide, GUIDE_STEP_COUNT } from './Guide'
import { FAQ, matchesQuery } from './faqData'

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

async function mount(node: React.ReactNode) {
  await act(async () => root.render(node))
  await act(async () => new Promise((r) => setTimeout(r, 0)))
}

const flush = () => act(async () => new Promise((r) => setTimeout(r, 0)))

function typeInto(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  setter.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

/** Visible buttons only: App keeps the screen under a page mounted but hidden. */
const button = (text: string) =>
  Array.from(container.querySelectorAll('button')).find(
    (b) => b.textContent?.trim().includes(text) && !b.closest('[hidden]'),
  ) as HTMLButtonElement | undefined

const press = (key: string) => act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })))

const guideTitle = () => container.querySelector('.guide-title')?.textContent ?? ''

beforeAll(async () => void (await loadRest()))

beforeEach(() => {
  localStorage.clear()
  window.history.replaceState(null, '', '/')
  window.scrollTo = vi.fn() as unknown as typeof window.scrollTo
  window.matchMedia = vi.fn().mockReturnValue({ matches: false }) as unknown as typeof window.matchMedia
  vi.stubGlobal('WebSocket', FakeSocket)
  HTMLMediaElement.prototype.pause = vi.fn()
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

async function onboard(name: string) {
  await act(async () => typeInto(container.querySelector('#name') as HTMLInputElement, name))
  await act(async () => button('Continue')!.click())
  const hindi = Array.from(container.querySelectorAll('[role="radio"]')).find((r) =>
    r.textContent?.includes('हिन्दी'),
  ) as HTMLButtonElement
  await act(async () => hindi.click())
  await act(async () => button('This is my language')!.click())
  await flush()
  // Voice setup: skip to a standard voice.
  await act(async () => button('Skip, use a standard voice')!.click())
  await flush()
}

describe('storage: guide seen flag', () => {
  it('is per user', () => {
    expect(hasSeenGuide(7)).toBe(false)
    markGuideSeen(7)
    expect(hasSeenGuide(7)).toBe(true)
    expect(hasSeenGuide(8)).toBe(false)
    expect(hasSeenGuide('7')).toBe(true)
  })
})

describe('first-time guide in the app', () => {
  beforeEach(() => {
    setFetcher(async (url) => {
      const u = String(url)
      if (u === '/api/users') return json(200, { id: 21, name: 'Ravi', language: 'hi-IN', voice_id: null })
      if (u.endsWith('/calls')) return json(200, [])
      return json(200, { starters: [] })
    })
  })

  it('shows once after onboarding, can be skipped, and not again for the same person', async () => {
    await mount(<App />)
    await onboard('Ravi')

    expect(container.querySelector('.guide')).not.toBeNull()
    expect(container.textContent).toContain('How Saath works')
    expect(guideTitle()).toContain('Speak your language')
    expect(hasSeenGuide(21)).toBe(false)

    await act(async () => button('Skip guide')!.click())
    expect(container.querySelector('.guide')).toBeNull()
    expect(container.textContent).toContain('Call home?')
    expect(hasSeenGuide(21)).toBe(true)

    // Start over and onboard again as the same person: straight to Home.
    await act(async () => button('Start over')!.click())
    await onboard('Ravi')
    expect(container.querySelector('.guide')).toBeNull()
    expect(container.textContent).toContain('Call home?')
  })

  it('finishing the last step goes Home', async () => {
    await mount(<App />)
    await onboard('Ravi')

    for (let i = 1; i < GUIDE_STEP_COUNT; i++) await act(async () => button('Next')!.click())
    expect(guideTitle()).toContain('a whole call')
    await act(async () => button('Start calling')!.click())
    await flush()

    expect(hasSeenGuide(21)).toBe(true)
    expect(container.querySelector('.guide')).toBeNull()
    expect(container.textContent).toContain('Call home?')
  })

  it('is skipped when a shared call is waiting', async () => {
    window.history.replaceState(null, '', '/?room=K7PM4Q')
    await mount(<App />)
    await onboard('Ravi')

    expect(container.querySelector('.guide')).toBeNull()
    expect(hasSeenGuide(21)).toBe(false)
    expect(new URL(window.location.href).searchParams.get('room')).toBe('K7PM4Q')
  })

  it('opens the FAQ from the top bar and keeps the screen underneath', async () => {
    localStorage.setItem('saath.session', JSON.stringify({ user: { id: 3, name: 'Asha', language: 'en-IN', voice_id: null }, token: 't3' }))
    await mount(<App />)
    expect(container.textContent).toContain('Call home?')

    const faqLink = container.querySelector('[data-nav="faq"]') as HTMLButtonElement
    await act(async () => faqLink.click())
    expect(window.location.hash).toBe('#faq')
    expect(faqLink.getAttribute('aria-current')).toBe('page')
    expect(container.querySelector('.faq')).not.toBeNull()
    expect(container.querySelector('.home')?.closest('[hidden]')).not.toBeNull()

    await act(async () => (container.querySelector('.faq .back') as HTMLButtonElement).click())
    await flush()
    expect(container.querySelector('.faq')).toBeNull()
    expect(container.querySelector('.home')?.closest('[hidden]')).toBeNull()
  })

  it('groups section links and opens destinations without a matching data-nav link', async () => {
    localStorage.setItem('saath.session', JSON.stringify({ user: { id: 3, name: 'Asha', language: 'en-IN', voice_id: null }, token: 't3' }))
    await mount(<App />)
    expect(Array.from(container.querySelectorAll('.topnav-link')).map((el) => el.textContent)).toEqual(['Home', 'Family', 'Plan', 'Letters', 'Memories'])
    expect(container.querySelector('.menu-btn')).toBeNull()
    const open = async (key: string) => {
      const link = container.querySelector(`[data-nav="${key}"]`) as HTMLButtonElement
      expect(link).not.toBeNull()
      await act(async () => link.click())
      await flush()
    }
    await open('family')
    expect(container.querySelector('.section-tabs')?.textContent).toBe('PeopleContactsChatCare')
    await open('care')
    expect(container.querySelector('.care-screen')).not.toBeNull()
    await open('letters')
    await open('wishes')
    expect(container.querySelector('.wishes-screen')).not.toBeNull()
    await open('history')
    await open('memory-book')
    expect(container.querySelector('.book-screen')).not.toBeNull()
    await open('guide')
    expect(container.querySelector('.guide')).not.toBeNull()
    await open('faq')
    expect(container.querySelector('.faq')).not.toBeNull()
  })

  it('hides the help links during a live call', async () => {
    localStorage.setItem('saath.session', JSON.stringify({ user: { id: 1, name: 'Asha', language: 'en-IN', voice_id: null }, token: 't1' }))
    window.history.replaceState(null, '', '/?room=ABC234#faq')
    setFetcher(async (url) =>
      String(url).includes('/join')
        ? json(200, { code: 'ABC234', users: [{ id: 1, name: 'Asha', language: 'en-IN', voice_id: null }], turns: [] })
        : json(200, []),
    )
    await mount(<App />)
    expect(container.querySelector('.topnav')).toBeNull()
    expect(container.querySelector('.faq')).toBeNull()
    expect(container.textContent).toContain('Ready to talk?')
  })
})

describe('Guide', () => {
  it('names past calls under Memories and the people pages under Family', async () => {
    await mount(<Guide firstTime={false} onDone={() => undefined} />)
    let found = false
    const dots = container.querySelectorAll('.guide-dot')
    for (let i = 0; i < dots.length; i++) {
      await act(async () => (dots[i] as HTMLButtonElement).click())
      found ||= container.querySelector('.guide-body')?.textContent?.includes('Past calls under Memories') ?? false
    }
    expect(found).toBe(true)
  })

  it('moves with buttons, dots and arrow keys, and Esc skips', async () => {
    const onDone = vi.fn()
    await mount(<Guide firstTime onDone={onDone} />)
    const first = guideTitle()
    expect(button('Back')!.disabled).toBe(true)

    await press('ArrowRight')
    expect(guideTitle()).not.toBe(first)
    expect(button('Back')!.disabled).toBe(false)
    await press('ArrowLeft')
    expect(guideTitle()).toBe(first)

    const dots = container.querySelectorAll('.guide-dot')
    expect(dots).toHaveLength(GUIDE_STEP_COUNT)
    await act(async () => (dots[3] as HTMLButtonElement).click())
    expect(dots[3].getAttribute('aria-current')).toBe('step')
    expect(guideTitle()).toContain('Tap to talk')

    await press('Escape')
    expect(onDone).toHaveBeenCalledWith('skipped')
  })

  it('swipes between steps on touch', async () => {
    await mount(<Guide firstTime={false} onDone={() => undefined} />)
    const stage = container.querySelector('.guide-stage') as HTMLElement
    const first = guideTitle()
    const swipe = async (from: number, to: number) => {
      await act(async () => {
        stage.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: from, clientY: 100, pointerId: 1, pointerType: 'touch' }))
        stage.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: to, clientY: 104, pointerId: 1, pointerType: 'touch' }))
      })
    }
    await swipe(300, 120)
    expect(guideTitle()).not.toBe(first)
    await swipe(120, 300)
    expect(guideTitle()).toBe(first)
    await swipe(300, 280) // too short to count
    expect(guideTitle()).toBe(first)
  })

  it('labels the reopened guide Close and Done', async () => {
    const onDone = vi.fn()
    await mount(<Guide firstTime={false} onDone={onDone} />)
    expect(button('Close')).toBeDefined()
    for (let i = 1; i < GUIDE_STEP_COUNT; i++) await act(async () => button('Next')!.click())
    await act(async () => button('Done')!.click())
    expect(onDone).toHaveBeenCalledWith('finished')
  })
})

describe('FAQ', () => {
  it('toggles answers with aria-expanded', async () => {
    await mount(<Faq onClose={() => undefined} onOpenGuide={() => undefined} />)
    const q = Array.from(container.querySelectorAll<HTMLButtonElement>('.faq-item button')).find((b) =>
      b.textContent?.includes('Which languages'),
    )!
    const panel = document.getElementById(q.getAttribute('aria-controls')!)!
    expect(q.getAttribute('aria-expanded')).toBe('false')
    expect(panel.hidden).toBe(true)

    await act(async () => q.click())
    expect(q.getAttribute('aria-expanded')).toBe('true')
    expect(panel.hidden).toBe(false)
    expect(panel.textContent).toContain('Odia')

    // More than one can be open at a time.
    const other = Array.from(container.querySelectorAll<HTMLButtonElement>('.faq-item button')).find((b) =>
      b.textContent?.includes('What is Saath'),
    )!
    await act(async () => other.click())
    expect(other.getAttribute('aria-expanded')).toBe('true')
    expect(q.getAttribute('aria-expanded')).toBe('true')

    await act(async () => q.click())
    expect(q.getAttribute('aria-expanded')).toBe('false')
  })

  it('filters questions as you search and shows an empty state', async () => {
    const onOpenGuide = vi.fn()
    await mount(<Faq onClose={() => undefined} onOpenGuide={onOpenGuide} />)
    const total = container.querySelectorAll('.faq-item').length
    expect(total).toBe(FAQ.reduce((n, s) => n + s.items.length, 0))

    const search = container.querySelector('input[type="search"]') as HTMLInputElement
    await act(async () => typeInto(search, 'iphone'))
    const items = container.querySelectorAll('.faq-item')
    expect(items.length).toBeGreaterThan(0)
    expect(items.length).toBeLessThan(total)
    expect(container.textContent).toContain("I can't hear anything")
    expect(container.querySelector('.faq-status')?.textContent).toMatch(/answer/)
    // A narrow search opens its answers.
    expect(items[0].querySelector('button')!.getAttribute('aria-expanded')).toBe('true')
    expect(container.querySelector('mark')?.textContent?.toLowerCase()).toBe('iphone')

    await act(async () => typeInto(search, 'zzqx'))
    expect(container.querySelectorAll('.faq-item')).toHaveLength(0)
    expect(container.textContent).toContain('Nothing matches')
    await act(async () => button('Clear search')!.click())
    expect(container.querySelectorAll('.faq-item')).toHaveLength(total)

    await act(async () => button('Open the guide')!.click())
    expect(onOpenGuide).toHaveBeenCalled()
  })

  it('matches every word of the query anywhere in the item', () => {
    const item = FAQ.flatMap((s) => s.items).find((i) => i.id === 'hinglish')!
    expect(matchesQuery(item, 'HINDI english')).toBe(true)
    expect(matchesQuery(item, 'hindi passport')).toBe(false)
    expect(matchesQuery(item, '   ')).toBe(true)
  })
})
