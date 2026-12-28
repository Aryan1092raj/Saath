// @vitest-environment jsdom
import '../test/failOnConsole'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setCareFetcher } from '../lib/careApi'
import { setFamilyFetcher } from '../lib/familyApi'
import { Letters } from './Letters'
import { Recorder } from '../audio/recorder'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

const me = { id: 1, name: 'Aryan', language: 'en-IN' as const, voice_id: null }
const nani = { id: 2, name: 'Nani', language: 'ta-IN', voice_id: null }

const letter = {
  id: 9,
  sender_id: 2,
  recipient_id: 1,
  sender: nani,
  recipient: me,
  source_language: 'ta-IN',
  target_language: 'en-IN',
  text: 'அன்புள்ள ஆர்யன்.',
  translation: 'Dear Aryan.\n\nThe mangoes are ripe.',
  preview: 'Dear Aryan. The mangoes are ripe.',
  degraded: false,
  duration_s: 64,
  voice: null,
  audio_url: null,
  created_at: '2026-12-21T09:00:00+00:00',
  read_at: null,
  unread: true,
}

let container: HTMLDivElement
let root: Root
let played: string[]

const flush = () => act(async () => new Promise((r) => setTimeout(r, 0)))
async function mount(node: React.ReactNode) {
  await act(async () => root.render(node))
  await flush()
}
const button = (text: string) =>
  Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes(text)) as HTMLButtonElement | undefined

beforeEach(() => {
  window.matchMedia = vi.fn().mockReturnValue({ matches: false }) as unknown as typeof window.matchMedia
  played = []
  vi.stubGlobal(
    'Audio',
    class {
      onended: (() => void) | null = null
      onerror: (() => void) | null = null
      constructor(public src: string) {}
      play() {
        played.push(this.src)
        return Promise.resolve()
      }
      pause() {}
    },
  )
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  setFamilyFetcher(async () =>
    json(200, { family: [{ user: nani, nickname: 'Nani', display_name: 'Nani', call_count: 2, starters: [] }] }),
  )
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  setCareFetcher((...args) => fetch(...args))
  setFamilyFetcher((...args) => fetch(...args))
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('Letters', () => {
  it('shows the letter layout while the inbox is unknown, then replaces it with data', async () => {
    let release: (response: Response) => void = () => undefined
    setCareFetcher(async (url) => String(url).endsWith('/letters') ? new Promise<Response>((resolve) => { release = resolve }) : json(200, { family: [] }))
    await mount(<Letters user={me} onBack={() => undefined} />)
    expect(container.querySelector('.letter-list.skeleton-group')).not.toBeNull()
    await act(async () => release(json(200, { inbox: [letter], sent: [], unread: 1 })))
    await flush()
    expect(container.querySelector('.letter-list.skeleton-group')).toBeNull()
    expect(container.querySelector('.letter-preview')?.textContent).toContain('mangoes')
  })

  it('opens a letter, marks it read and reads it aloud', async () => {
    const seen: string[] = []
    setCareFetcher(async (url) => {
      const u = String(url)
      seen.push(u)
      if (u.endsWith('/read')) return json(200, { ...letter, unread: false, read_at: 'now' })
      if (u.endsWith('/speak')) return json(200, { audio_url: '/api/letters/9/audio.wav', voice: 'bulbul' })
      return json(200, { inbox: [letter], sent: [], unread: 1 })
    })
    await mount(<Letters user={me} onBack={() => undefined} />)
    expect(button('Inbox (1)')).toBeDefined()
    expect(container.querySelector('.letter-preview')?.textContent).toContain('mangoes')
    // a sealed envelope waits until a letter is opened, then unfolds
    expect(container.querySelector('.letter-scene')?.getAttribute('data-pose')).toBe('rest')
    expect(container.querySelector('.env-fallback')).not.toBeNull()

    await act(async () => (container.querySelector('.letter-head') as HTMLButtonElement).click())
    await flush()
    expect(container.querySelector('.letter-scene')?.getAttribute('data-pose')).toBe('open')
    expect(seen).toContain('/api/letters/9/read')
    expect(container.querySelectorAll('.letter-paper p')).toHaveLength(2)
    expect(container.querySelector('.letter-original summary')?.textContent).toContain('In their words')
    expect(button('Inbox')?.textContent).toBe('Inbox')

    await act(async () => button('Read it to me')!.click())
    await flush()
    expect(seen).toContain('/api/letters/9/speak')
    expect(played.filter((src) => !src.startsWith('data:'))).toEqual(['/api/letters/9/audio.wav'])
  })

  it.each([
    ['cloned', true],
    ['bulbul', false],
  ])('after playing a %s letter, says it is an AI voice: %s', async (voice, labelled) => {
    setCareFetcher(async (url) =>
      String(url).endsWith('/speak')
        ? json(200, { audio_url: '/api/letters/9/audio.wav', voice })
        : json(200, { inbox: [{ ...letter, unread: false }], sent: [], unread: 0 }),
    )
    await mount(<Letters user={me} onBack={() => undefined} />)
    await act(async () => (container.querySelector('.letter-head') as HTMLButtonElement).click())
    expect(container.textContent).not.toContain('AI voice')
    await act(async () => button('Read it to me')!.click())
    await flush()
    expect(container.textContent?.includes('AI voice, watermarked by Sarvam')).toBe(labelled)
  })

  it('shows family to write to and an empty inbox', async () => {
    setCareFetcher(async () => json(200, { inbox: [], sent: [], unread: 0 }))
    await mount(<Letters user={me} onBack={() => undefined} />)
    expect(container.textContent).toContain('No letters yet')
    await act(async () => button('Write a letter')!.click())
    await flush()
    const chip = container.querySelector('.letter-to-chip') as HTMLButtonElement
    expect(chip.textContent).toContain('Nani')
    await act(async () => chip.click())
    // a fresh sheet lies open, still blank
    expect(container.querySelector('.letter-scene')?.getAttribute('data-pose')).toBe('open')
    expect((container.querySelector('.env-fallback') as HTMLElement).style.getPropertyValue('--written')).toBe('0.000')
    expect(container.querySelector('.letter-rec')?.getAttribute('aria-label')).toContain('letter to Nani')
    expect(container.querySelector('.letter-clock')?.textContent).toContain('0:00')
  })

  it('keeps the tabs on the letter while recording, and a double tap on stop is one stop', async () => {
    setCareFetcher(async () => json(200, { inbox: [], sent: [], unread: 0 }))
    let finish: (() => void) | null = null
    vi.spyOn(Recorder.prototype, 'start').mockResolvedValue(undefined)
    vi.spyOn(Recorder.prototype, 'stop').mockImplementation(
      () => new Promise((resolve) => (finish = () => resolve({ blob: new Blob(['x']), seconds: 4 }))),
    )
    vi.spyOn(Recorder.prototype, 'close').mockImplementation(() => undefined)
    vi.spyOn(Recorder.prototype, 'cancel').mockImplementation(() => undefined)
    await mount(<Letters user={me} onBack={() => undefined} />)
    await act(async () => button('Write a letter')!.click())
    await flush()
    await act(async () => (container.querySelector('.letter-to-chip') as HTMLButtonElement).click())
    await act(async () => (container.querySelector('.letter-rec') as HTMLButtonElement).click())
    await flush()
    const inbox = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find((t) => t.textContent?.startsWith('Inbox'))!
    expect(inbox.disabled).toBe(true)
    const stop = container.querySelector('.letter-rec') as HTMLButtonElement
    await act(async () => {
      stop.click()
      stop.click()
    })
    await act(async () => finish?.())
    await flush()
    expect(container.textContent).not.toContain('very short')
    expect(container.textContent).toContain('recorded')
    expect(Recorder.prototype.start).toHaveBeenCalledTimes(1)
    expect(inbox.disabled).toBe(false)
  })

  it('shows a friendly error when the list fails', async () => {
    setCareFetcher(async () => json(500, { error: { code: 'internal', message: 'boom' } }))
    await mount(<Letters user={me} onBack={() => undefined} />)
    expect(container.querySelector('.notice')).not.toBeNull()
  })
})
