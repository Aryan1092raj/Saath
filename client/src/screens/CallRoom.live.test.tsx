// @vitest-environment jsdom
import '../test/failOnConsole'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setFetcher, type User } from '../lib/api'
import { setShareFetcher } from '../lib/shareApi'
import type { MicLike } from '../audio/stream'
import { setMicFactory } from '../audio/streamSession'
import { CallRoom } from './CallRoom'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

class FakeSocket {
  static instances: FakeSocket[] = []
  readyState = 0
  bufferedAmount = 0
  binaryType = 'blob'
  sent: unknown[] = []
  onopen: (() => void) | null = null
  onmessage: ((e: { data: string }) => void) | null = null
  onclose: ((e: { code: number }) => void) | null = null
  onerror: (() => void) | null = null
  constructor(readonly url: string) {
    FakeSocket.instances.push(this)
  }
  send(data: unknown) {
    this.sent.push(data)
  }
  close() {
    this.readyState = 3
  }
}

class FakeMic implements MicLike {
  static last: FakeMic | null = null
  onFrame: ((f: ArrayBuffer) => void) | null = null
  onLevel: ((l: number) => void) | null = null
  onLost: (() => void) | null = null
  closed = false
  constructor() {
    FakeMic.last = this
  }
  async open() {}
  close() {
    this.closed = true
  }
  emit(value: number) {
    const buf = new ArrayBuffer(3200)
    new DataView(buf).setInt16(0, value, true)
    this.onFrame?.(buf)
  }
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

const ME: User = { id: 1, name: 'Asha', language: 'hi-IN', voice_id: null }
const NANI: User = { id: 2, name: 'Nani', language: 'ta-IN', voice_id: null }

let container: HTMLDivElement
let root: Root
let restoreMic: () => void

const roomSocket = () => FakeSocket.instances.find((s) => s.url.includes('/ws/rooms/'))!
const liveSockets = () => FakeSocket.instances.filter((s) => s.url.includes('/ws/live/'))
const toRoom = async (msg: unknown) => {
  await act(async () => {
    roomSocket().onmessage?.({ data: JSON.stringify(msg) })
  })
}
const toLive = async (msg: unknown) => {
  await act(async () => {
    liveSockets().at(-1)!.onmessage?.({ data: JSON.stringify(msg) })
  })
}
const flush = () => act(async () => new Promise((r) => setTimeout(r, 0)))
const liveSwitch = () => container.querySelector('[role="switch"]') as HTMLButtonElement
const click = async (el: HTMLElement) => {
  await act(async () => {
    el.click()
  })
  await flush()
}
const button = (text: string) =>
  Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes(text)) as HTMLButtonElement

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
  FakeMic.last = null
  restoreMic = (() => {
    const prev = setMicFactory(() => new FakeMic())
    return () => setMicFactory(prev)
  })()
  setFetcher(async () => json(200, { code: 'ABC123', users: [ME, NANI], turns: [] }))
  setShareFetcher(async () => json(200, { shares: [] }))
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  restoreMic()
  vi.unstubAllGlobals()
  setFetcher((...args) => fetch(...args))
  setShareFetcher((...args) => fetch(...args))
})

async function joinCall() {
  await act(async () => {
    root.render(<CallRoom user={ME} code="ABC123" starters={[]} onEnded={() => {}} onLeave={() => {}} />)
  })
  await flush()
  await click(button('Join with audio'))
}

async function goLive() {
  await click(liveSwitch())
  const live = liveSockets().at(-1)!
  await act(async () => {
    live.readyState = 1
    live.onopen?.()
  })
  await toLive({ type: 'live_ready', language_code: 'hi-IN' })
  return live
}

describe('CallRoom live mode', () => {
  it('shows the words while the voice is made, once, and keeps the next sentence apart', async () => {
    await joinCall()
    const early = { type: 'live_partial', user_id: 2, text: 'Khana khaya?', final: true, language: 'hi-IN' }
    await toRoom({ type: 'processing', speaker_id: 2, user_id: 2 })
    await toRoom(early)
    // The next sentence is already being heard, in Nani's own language.
    await toRoom({ type: 'live_partial', user_id: 2, text: 'சரி' })
    expect(container.querySelector('.bubble.pending .translation')?.textContent).toBe('Khana khaya?')
    expect(container.querySelector('.live-caption.them')?.textContent).toContain('சரி')
    await toRoom({
      type: 'turn',
      turn: { id: 9, speaker_id: 2, listener_id: 1, source_language: 'ta-IN', target_language: 'hi-IN',
        transcript: 'சாப்பிட்டாயா?', translation: 'Khana khaya?', audio_url: null },
    })
    expect(container.querySelector('.bubble.pending')).toBeNull()
    expect(container.textContent!.split('Khana khaya?')).toHaveLength(2)
  })

  it('starts by itself after joining when Settings asks for it', async () => {
    localStorage.setItem('saath.liveDefault', '1')
    await joinCall()
    expect(liveSockets()).toHaveLength(1)
    expect(liveSwitch().getAttribute('aria-checked')).toBe('true')
    // Turning it off is respected: it does not come back on by itself.
    await click(liveSwitch())
    await flush()
    expect(liveSwitch().getAttribute('aria-checked')).toBe('false')
    expect(liveSockets()).toHaveLength(1)
  })

  it('goes off and says so when the microphone is taken away', async () => {
    await joinCall()
    const live = await goLive()
    await act(async () => FakeMic.last!.onLost?.())
    expect(liveSwitch().getAttribute('aria-checked')).toBe('false')
    expect(live.readyState).toBe(3)
    expect(container.textContent).toContain('Your microphone stopped. Turn Live on again.')
  })

  it('is off by default and leaves hold-to-talk alone', async () => {
    await joinCall()
    expect(liveSwitch().getAttribute('aria-checked')).toBe('false')
    expect(liveSwitch().disabled).toBe(false)
    expect(liveSockets()).toHaveLength(0)
    expect(container.querySelector('.state-chip')?.textContent).not.toContain('Listening')
  })

  it('streams the mic, shows listening and both partial captions', async () => {
    await joinCall()
    const live = await goLive()
    expect(live.url).toContain('/ws/live/ABC123?user_id=1')
    expect(live.sent[0]).toBe(JSON.stringify({ type: 'start' }))
    expect(liveSwitch().getAttribute('aria-checked')).toBe('true')
    expect(container.querySelector('.state-chip')?.textContent).toBe('Listening…')
    expect(container.querySelector('.talk-hint')?.textContent).toContain('Live: just talk')
    expect(container.querySelector('.live-tip')?.textContent).toContain('Headphones recommended')

    FakeMic.last!.emit(4321)
    const frame = live.sent.at(-1) as ArrayBuffer
    expect(frame).toBeInstanceOf(ArrayBuffer)
    expect(new DataView(frame).getInt16(0, true)).toBe(4321)

    await toRoom({ type: 'live_state', user_id: 2, on: true })
    expect(container.querySelector('.live-peer')?.textContent).toContain('Nani is on live')
    await toRoom({ type: 'live_partial', user_id: 2, text: 'வணக்கம்' })
    await toRoom({ type: 'live_partial', user_id: 1, text: 'namaste' })
    expect(container.querySelector('.live-caption.them')?.textContent).toContain('வணக்கம்')
    expect(container.querySelector('.live-caption.you')?.textContent).toContain('namaste')
    expect(container.querySelector('.state-chip')?.textContent).toBe('You are speaking')

    // The turn replaces the speaker's caption and is marked as live.
    await toRoom({
      type: 'turn',
      turn: {
        id: 5, speaker_id: 1, listener_id: 2, source_language: 'hi-IN', target_language: 'ta-IN',
        transcript: 'namaste', translation: 'வணக்கம்', audio_url: '/api/audio/5.wav', voice: 'bulbul', mode: 'live',
      },
    })
    expect(container.querySelector('.live-caption.you')).toBeNull()
    expect(container.querySelector('.live-caption.them')).not.toBeNull()
    expect(container.querySelector('.bubble .translation')?.textContent).toBe('வணக்கம்')
  })

  it('mutes the mic while the other person is heard (half-duplex)', async () => {
    await joinCall()
    const live = await goLive()
    await toRoom({
      type: 'turn',
      turn: {
        id: 7, speaker_id: 2, listener_id: 1, source_language: 'ta-IN', target_language: 'hi-IN',
        transcript: 'x', translation: 'y', audio_url: '/api/audio/7.wav', voice: 'bulbul',
      },
    })
    await flush()
    expect(container.querySelector('.talk-hint')?.textContent).toBe('Paused while their voice plays')
    FakeMic.last!.emit(4321)
    expect(new DataView(live.sent.at(-1) as ArrayBuffer).getInt16(0, true)).toBe(0)
  })

  it('turns off cleanly: stop sent, mic closed, hold-to-talk back', async () => {
    await joinCall()
    const live = await goLive()
    const mic = FakeMic.last!
    await click(liveSwitch())
    expect(live.sent.at(-1)).toBe(JSON.stringify({ type: 'stop' }))
    expect(mic.closed).toBe(true)
    expect(liveSwitch().getAttribute('aria-checked')).toBe('false')
    expect(container.querySelector('.talk-hint')?.textContent).not.toContain('Live')
  })

  it('shows why the server ended live mode', async () => {
    await joinCall()
    await goLive()
    await toLive({ type: 'live_closed', reason: 'idle', message: 'Live mode stopped after a minute of silence.' })
    expect(liveSwitch().getAttribute('aria-checked')).toBe('false')
    expect(container.querySelector('.live-note')?.textContent).toBe('Live mode stopped after a minute of silence.')
    expect(FakeMic.last!.closed).toBe(true)
  })

  it('closes the live socket when the screen unmounts', async () => {
    await joinCall()
    const live = await goLive()
    act(() => root.unmount())
    expect(live.readyState).toBe(3)
    root = createRoot(container)
  })
})
