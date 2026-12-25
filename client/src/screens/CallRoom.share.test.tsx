// @vitest-environment jsdom
import '../test/failOnConsole'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setFetcher, type User } from '../lib/api'
import { setShareFetcher } from '../lib/shareApi'
import { CallRoom, mergeFeed } from './CallRoom'
import { RecapPlayer } from './Summary'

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

const ME: User = { id: 1, name: 'Asha', language: 'en-IN', voice_id: null }
const NANI: User = { id: 2, name: 'Nani', language: 'ta-IN', voice_id: null }

const SHARE = {
  id: 4,
  room_code: 'ABC123',
  sharer_id: 2,
  listener_id: 1,
  kind: 'image',
  source_language: 'ta-IN',
  target_language: 'en-IN',
  original_text: 'அரிசி 2 கப், பருப்பு 1 கப்',
  translation: 'Rice 2 cups, dal 1 cup',
  truncated: false,
  image_url: '/api/shares/4/image',
  audio_url: null,
  created_at: '2026-12-23T10:00:05+00:00',
}

const TURN = {
  id: 9,
  speaker_id: 2,
  listener_id: 1,
  source_language: 'te-IN',
  target_language: 'en-IN',
  transcript: 'నేను వస్తాను',
  translation: 'I will come',
  audio_url: null,
  voice: 'bulbul',
  speaker_language: 'ta-IN',
  language_switched: true,
  created_at: '2026-12-23T10:00:00+00:00',
}

let container: HTMLDivElement
let root: Root
let shareCalls: { url: string; body: unknown }[]

const push = async (msg: unknown) => {
  await act(async () => {
    FakeSocket.instances.at(-1)!.onmessage?.({ data: JSON.stringify(msg) })
  })
}
const flush = () => act(async () => new Promise((r) => setTimeout(r, 0)))
const button = (text: string) =>
  Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes(text)) as
    | HTMLButtonElement
    | undefined

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  window.matchMedia = vi.fn().mockReturnValue({ matches: false }) as unknown as typeof window.matchMedia
  vi.stubGlobal('WebSocket', FakeSocket)
  HTMLMediaElement.prototype.pause = vi.fn()
  HTMLMediaElement.prototype.play = vi.fn().mockResolvedValue(undefined)
  URL.createObjectURL = vi.fn().mockReturnValue('blob:x')
  URL.revokeObjectURL = vi.fn()
  FakeSocket.instances = []
  shareCalls = []
  setFetcher(async () => json(200, { code: 'ABC123', users: [ME, NANI], turns: [] }))
  setShareFetcher(async (url, init) => {
    const u = String(url)
    shareCalls.push({ url: u, body: init?.body && typeof init.body === 'string' ? JSON.parse(init.body) : null })
    if (u.endsWith('/shares')) return json(200, { shares: [] })
    if (u.endsWith('/speak')) return json(200, { audio_url: '/api/shares/4/audio.wav' })
    if (u.endsWith('/roman')) return json(200, { captions: { '9': { transcript: 'nenu vastanu', translation: null } } })
    if (u.endsWith('/recap'))
      return json(200, { text: 'You talked about rice.', language: 'en-IN', audio_url: '/api/rooms/ABC123/recap/1.wav', cached: false })
    return json(404, { error: { code: 'not_found', message: 'x' } })
  })
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
  setFetcher((...args) => fetch(...args))
  setShareFetcher((...args) => fetch(...args))
})

async function renderCall() {
  await act(async () => {
    root.render(<CallRoom user={ME} code="ABC123" starters={[]} onEnded={() => {}} onLeave={() => {}} />)
  })
  await flush()
}

describe('CallRoom sharing', () => {
  it('shows a pushed share and reads it aloud on request', async () => {
    await renderCall()
    expect(shareCalls[0].url).toBe('/api/rooms/ABC123/shares')
    expect(sessionStorage.getItem('saath.lastCall')).toContain('ABC123')

    await push({ type: 'share_processing', user_id: 2, share_id: 4 })
    expect(container.textContent).toContain('Nani is sharing a photo')

    await push({ type: 'share', share: SHARE })
    expect(container.textContent).not.toContain('Nani is sharing a photo')
    const card = container.querySelector('.share-card')
    expect(card?.textContent).toContain('Nani shared')
    expect(card?.querySelector('.share-translation')?.textContent).toBe('Rice 2 cups, dal 1 cup')
    expect(card?.querySelector('img')?.getAttribute('src')).toBe('/api/shares/4/image')
    expect(card?.querySelector('.share-original summary')?.textContent).toContain('தமிழ்')

    // The same share twice (REST + socket) shows once.
    await push({ type: 'share', share: SHARE })
    expect(container.querySelectorAll('.share-card')).toHaveLength(1)

    await act(async () => {
      button('Read it to me')!.click()
    })
    await flush()
    expect(shareCalls.at(-1)).toEqual({ url: '/api/shares/4/speak', body: { user_id: 1 } })
    expect(HTMLMediaElement.prototype.play).toHaveBeenCalled()
  })

  it('clears the pending card when the partner share fails', async () => {
    await renderCall()
    await push({ type: 'share_processing', user_id: 2 })
    expect(container.textContent).toContain('Nani is sharing a photo')
    await push({ type: 'error', kind: 'share', user_id: 2, error: { code: 'no_text', message: 'No writing' } })
    expect(container.textContent).not.toContain('Nani is sharing a photo')
  })

  it('marks a switched language and shows Roman captions when toggled', async () => {
    await renderCall()
    await push({ type: 'turn', turn: TURN })
    const badge = container.querySelector('.lang-badge')
    expect(badge?.textContent).toContain('తెలుగు')
    expect(container.querySelector('.roman')).toBeNull()

    const toggle = container.querySelector('.share-bar .caption-toggle input') as HTMLInputElement
    await act(async () => {
      toggle.click()
    })
    await flush()
    expect(shareCalls.find((c) => c.url.endsWith('/roman'))?.body).toEqual({ user_id: 1, turn_ids: [9] })
    expect(container.querySelector('.roman-original')?.textContent).toBe('nenu vastanu')
    expect(container.querySelector('.roman-translation')).toBeNull()
    expect(localStorage.getItem('saath.romanCaptions')).toBe('1')
  })

  it('has a share button whose file input offers camera, gallery and PDF', async () => {
    await renderCall()
    const input = container.querySelector('input[type="file"]') as HTMLInputElement
    expect(input.getAttribute('accept')).toContain('application/pdf')
    // `capture` would open the camera straight away on phones, with no way to pick a saved photo or a PDF.
    expect(input.hasAttribute('capture')).toBe(false)
    expect(button('Share photo')?.disabled).toBe(false)
  })
})

describe('mergeFeed', () => {
  it('orders turns and shares by time', () => {
    const items = mergeFeed(
      [{ ...TURN, id: 1, created_at: '2026-12-23T10:00:10+00:00' } as never, TURN as never],
      [SHARE as never],
    )
    expect(items.map((i) => (i.kind === 'turn' ? `t${i.turn.id}` : `s${i.share.id}`))).toEqual(['t9', 's4', 't1'])
  })
})

describe('RecapPlayer', () => {
  it('fetches the recap and shows a player', async () => {
    await act(async () => {
      root.render(<RecapPlayer code="ABC123" userId={1} />)
    })
    await act(async () => {
      button('Hear recap')!.click()
    })
    await flush()
    expect(shareCalls.at(-1)).toEqual({ url: '/api/rooms/ABC123/recap', body: { user_id: 1 } })
    expect(container.querySelector('audio')?.getAttribute('src')).toBe('/api/rooms/ABC123/recap/1.wav')
    expect(container.textContent).toContain('You talked about rice.')
  })

  it('shows a friendly error', async () => {
    setShareFetcher(async () => json(409, { error: { code: 'conflict', message: 'not ready' } }))
    await act(async () => {
      root.render(<RecapPlayer code="ABC123" userId={1} />)
    })
    await act(async () => {
      button('Hear recap')!.click()
    })
    await flush()
    expect(container.querySelector('.recap-error')).not.toBeNull()
    expect(button('Hear recap')).toBeDefined()
  })
})
