// @vitest-environment jsdom
import '../test/failOnConsole'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setFetcher, type User } from '../lib/api'
import { setShareFetcher } from '../lib/shareApi'
import { CallRoom } from './CallRoom'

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

const TURN = {
  id: 11,
  speaker_id: 2,
  listener_id: 1,
  source_language: 'ta-IN',
  target_language: 'en-IN',
  transcript: 'சாப்பிட்டியா?',
  translation: 'Did you eat?',
  audio_url: '/api/audio/11.wav',
  voice: 'bulbul',
  timings_ms: { stt: 300, translate: 200, tts: 900 },
  created_at: '2026-12-23T10:00:00+00:00',
}

let container: HTMLDivElement
let root: Root
let play: ReturnType<typeof vi.fn>

const flush = () => act(async () => new Promise((r) => setTimeout(r, 0)))
const button = (text: string) =>
  Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes(text)) as HTMLButtonElement | undefined
const push = (msg: unknown) =>
  act(async () => {
    FakeSocket.instances.at(-1)!.onmessage?.({ data: JSON.stringify(msg) })
  })

beforeEach(() => {
  window.matchMedia = vi.fn().mockReturnValue({ matches: false }) as unknown as typeof window.matchMedia
  vi.stubGlobal('WebSocket', FakeSocket)
  FakeSocket.instances = []
  play = vi.fn().mockResolvedValue(undefined)
  HTMLMediaElement.prototype.play = play as unknown as HTMLMediaElement['play']
  HTMLMediaElement.prototype.pause = vi.fn()
  URL.createObjectURL = vi.fn().mockReturnValue('blob:x')
  URL.revokeObjectURL = vi.fn()
  setFetcher(async () => json(200, { code: 'ABC123', users: [ME, NANI], turns: [] }))
  setShareFetcher(async () => json(200, { shares: [] }))
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
  setFetcher((...a) => fetch(...a))
  setShareFetcher((...a) => fetch(...a))
})

async function renderCall() {
  await act(async () => {
    root.render(<CallRoom user={ME} code="ABC123" starters={[]} onEnded={() => {}} onLeave={() => {}} />)
  })
  await flush()
}

describe('CallRoom audio gate', () => {
  it('focuses "Join with audio" and ignores a second tap while it gets ready', async () => {
    await renderCall()
    const join = button('Join with audio')!
    expect(document.activeElement).toBe(join)
    // the room behind the dialog is out of reach of Tab and screen readers
    expect(container.querySelector('.talk-dock')?.hasAttribute('inert')).toBe(true)
    await act(async () => {
      join.click()
      join.click()
    })
    await flush()
    // One silent unlock clip, not two.
    expect(play).toHaveBeenCalledTimes(1)
    expect(container.querySelector('.gate[role="dialog"]')).toBeNull()
    expect(container.querySelector('.talk-dock')?.hasAttribute('inert')).toBe(false)
    // No microphone in jsdom: the room says so and still lets you listen.
    expect(container.querySelector('.talk-hint')?.textContent).toContain('Microphone is off')
  })

  it('offers a tap to play replies when the browser blocks sound again', async () => {
    await renderCall()
    await act(async () => button('Join with audio')!.click())
    await flush()
    // The next clip is blocked (iOS after the tab was in the background).
    play.mockRejectedValueOnce(Object.assign(new Error('blocked'), { name: 'NotAllowedError' }))
    await push({ type: 'turn', turn: TURN })
    await flush()
    expect(container.textContent).toContain('Your browser paused the sound')
    // Any tap in the room unlocks it and the waiting reply plays.
    await act(async () => {
      container.querySelector('.call')!.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    })
    await flush()
    expect(container.textContent).not.toContain('Your browser paused the sound')
    expect(play.mock.instances.length).toBeGreaterThanOrEqual(3)
  })
})

describe('CallRoom with the server\'s own socket events', () => {
  it('names the person who joins from the room state in a `joined` event', async () => {
    // The host is alone when the room opens.
    setFetcher(async () => json(200, { code: 'ABC123', users: [ME], turns: [], ended: false, online: [] }))
    await renderCall()
    expect(container.querySelector('.call-title strong')?.textContent).toBe('Waiting for family')
    // What the backend broadcasts when Nani connects (backend/app/routes/rooms.py).
    await push({
      type: 'joined',
      user_id: 2,
      room: { code: 'ABC123', status: 'active', host: ME, guest: NANI, users: [ME, NANI], turns: [], ended: false, online: [1, 2] },
    })
    expect(container.querySelector('.call-title strong')?.textContent).toBe('You & Nani')
    expect(container.querySelector('.call-title')?.textContent).toContain('தமிழ்')
    expect(container.textContent).not.toContain('undefined')
    await act(async () => button('Join with audio')!.click())
    await flush()
    expect(container.querySelector('.talk-hint')?.textContent).not.toContain('undefined')
  })
})

describe('coming back after a dropped connection', () => {
  const room = (turns: unknown[], extra = {}) => ({
    type: 'joined',
    user_id: 1,
    room: { code: 'ABC123', status: 'active', host: ME, guest: NANI, users: [ME, NANI], turns, ended: false, online: [1, 2], ...extra },
  })

  it('shows the turns it missed once, without playing them', async () => {
    await renderCall()
    await act(async () => button('Join with audio')!.click())
    await flush()
    await push(room([]))
    play.mockClear()
    await push(room([TURN]))
    await push(room([TURN]))
    await flush()
    expect(container.querySelectorAll('.bubble')).toHaveLength(1)
    expect(container.textContent).toContain('Did you eat?')
    expect(play).not.toHaveBeenCalled()
  })

  it('says so when the call ended meanwhile', async () => {
    await renderCall()
    await push(room([]))
    await push(room([], { status: 'ended', ended: true }))
    expect(container.querySelector('#ended-title')).not.toBeNull()
  })
})

describe('ending a call', () => {
  it('ends once, however quickly the button is tapped', async () => {
    const posts: string[] = []
    setFetcher(async (url, init) => {
      const u = String(url)
      if ((init as RequestInit | undefined)?.method === 'POST') posts.push(u)
      if (u.endsWith('/end')) return json(200, { status: 'pending', participants: [ME, NANI] })
      return json(200, { code: 'ABC123', users: [ME, NANI], turns: [] })
    })
    const onEnded = vi.fn()
    await act(async () => {
      root.render(<CallRoom user={ME} code="ABC123" starters={[]} onEnded={onEnded} onLeave={() => {}} />)
    })
    await flush()
    await act(async () => button('Join with audio')!.click())
    await flush()
    const end = button('End call')!
    await act(async () => end.click())
    await act(async () => {
      end.click()
      end.click()
      end.click()
    })
    await flush()
    expect(posts.filter((p) => p.endsWith('/end'))).toHaveLength(1)
    expect(onEnded).toHaveBeenCalledTimes(1)
  })

  it('takes everyone else to the summary at once', async () => {
    const onEnded = vi.fn()
    await act(async () => {
      root.render(<CallRoom user={ME} code="ABC123" starters={[]} onEnded={onEnded} onLeave={() => {}} />)
    })
    await flush()
    await push({ type: 'ended', status: 'pending', participants: [ME, NANI] })
    expect(onEnded).toHaveBeenCalledWith({ partnerName: 'Nani', code: 'ABC123', userId: 1 })
  })

  it('says so in a second tab after leaving, and does not reconnect', async () => {
    await renderCall()
    const sockets = FakeSocket.instances.length
    await act(async () => {
      ;(FakeSocket.instances.at(-1) as unknown as { onclose: (e: { code: number }) => void }).onclose({ code: 4410 })
    })
    expect(container.textContent).toContain('You left this call')
    await act(async () => new Promise((r) => setTimeout(r, 1200)))
    expect(FakeSocket.instances).toHaveLength(sockets)
  })
})

