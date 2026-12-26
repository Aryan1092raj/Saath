// @vitest-environment jsdom
import '../test/failOnConsole'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ClipQueue } from '../audio/player'
import { setFetcher, type User } from '../lib/api'
import { setShareFetcher } from '../lib/shareApi'
import { parseRoomEvent } from '../lib/ws'
import { CallRoom } from './CallRoom'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

class FakeSocket {
  static last: FakeSocket
  onopen: (() => void) | null = null
  onmessage: ((e: { data: string }) => void) | null = null
  onclose: (() => void) | null = null
  onerror: (() => void) | null = null
  constructor() {
    FakeSocket.last = this
  }
  close() {}
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

const ME: User = { id: 1, name: 'Asha', language: 'en-IN', voice_id: null }
const NANI: User = { id: 2, name: 'Nani', language: 'ta-IN', voice_id: null }

let container: HTMLDivElement
let root: Root
let sent: { text: string; key: string }[]
let reacted: unknown[]
let failNext: boolean

const flush = () => act(async () => new Promise((r) => setTimeout(r, 0)))
const button = (text: string) =>
  Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes(text)) as HTMLButtonElement
const box = () => container.querySelector('.type-box input') as HTMLInputElement

async function type(text: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(box(), text)
    box().dispatchEvent(new Event('input', { bubbles: true }))
  })
}
async function send() {
  await act(async () => button('Send').click())
  await flush()
}

beforeEach(async () => {
  localStorage.clear()
  sent = []
  reacted = []
  failNext = false
  window.matchMedia = vi.fn().mockReturnValue({ matches: false }) as unknown as typeof window.matchMedia
  vi.stubGlobal('WebSocket', FakeSocket)
  HTMLMediaElement.prototype.play = vi.fn().mockResolvedValue(undefined)
  HTMLMediaElement.prototype.pause = vi.fn()
  URL.createObjectURL = vi.fn().mockReturnValue('blob:x')
  URL.revokeObjectURL = vi.fn()
  setFetcher(async (url, init) => {
    if (String(url).endsWith('/reactions')) {
      reacted.push(JSON.parse(String(init?.body)))
      return json(200, { ok: true })
    }
    if (String(url).endsWith('/turns') && init?.method === 'POST') {
      const form = init.body as FormData
      sent.push({ text: String(form.get('text')), key: String(form.get('client_key')) })
      if (failNext) {
        failNext = false
        return json(502, { error: { code: 'upstream_error', message: 'Try again' } })
      }
      return json(200, {
        id: 50 + sent.length, speaker_id: 1, listener_id: 2, source_language: 'en-IN', target_language: 'ta-IN',
        transcript: form.get('text'), translation: 'வணக்கம்', audio_url: null, voice: 'bulbul',
        timings_ms: { stt: 0, translate: 200, tts: 900 }, created_at: '2026-12-23T10:00:00+00:00',
      })
    }
    return json(200, { code: 'ABC123', users: [ME, NANI], turns: [] })
  })
  setShareFetcher(async () => json(200, { shares: [] }))
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () => {
    root.render(<CallRoom user={ME} code="ABC123" starters={[]} onEnded={() => {}} onLeave={() => {}} />)
  })
  await flush()
  await act(async () => button('Join with audio').click())
  await flush()
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
  setFetcher((...a) => fetch(...a))
  setShareFetcher((...a) => fetch(...a))
})

describe('typing in a call', () => {
  // jsdom has no microphone, so the box is open by itself: typing is the way in.
  it('sends the words, clears the box and does not claim to have heard anything', async () => {
    window.history.replaceState(null, '', '/?debug=1')
    await type('  hello nani ')
    await send()
    expect(sent.map((s) => s.text)).toEqual(['hello nani'])
    expect(box().value).toBe('')
    expect(container.querySelector('.feed')?.textContent).toContain('hello nani')
    expect(container.querySelector('.timings')?.textContent).toBe('translate 200 ms · voice 900 ms')
    window.history.replaceState(null, '', '/')
  })

  it('keeps the words after a failure, and only the same words keep their key', async () => {
    failNext = true
    await type('hello')
    await send()
    expect(box().value).toBe('hello')
    await send()
    expect(sent[1]).toEqual(sent[0])

    failNext = true
    await type('dinner?')
    await send()
    await type('dinner at 8?')
    await send()
    expect(sent[3].key).not.toBe(sent[2].key)
  })
})

describe('reactions', () => {
  it('shows a reaction when the server sends it, not on the tap', async () => {
    await act(async () => (container.querySelector('[aria-label="Send a heart"]') as HTMLButtonElement).click())
    expect(reacted).toEqual([{ reaction: 'heart' }])
    expect(container.querySelector('.reaction-pop')).toBeNull()
    await act(async () => FakeSocket.last.onmessage?.({ data: '{"type":"reaction","user_id":2,"reaction":"heart"}' }))
    expect(container.querySelector('.reaction-pops[role="status"]')?.textContent).toContain('Nani sent a heart')
  })

  it('ignores a reaction it does not know', () => {
    expect(parseRoomEvent('{"type":"reaction","user_id":2,"reaction":"rocket"}')).toBeNull()
  })
})

describe('slower voices', () => {
  it('sets the default speed too, so the next clip stays slow, and remembers the choice', async () => {
    const setRate = vi.spyOn(ClipQueue.prototype, 'setRate')
    const toggle = Array.from(container.querySelectorAll('.call-extras input'))[0] as HTMLInputElement
    await act(async () => toggle.click())
    expect(setRate).toHaveBeenLastCalledWith(0.8)
    expect(localStorage.getItem('saath.slowVoices')).toBe('1')

    const audio = new Audio()
    vi.stubGlobal('Audio', function () {
      return audio
    })
    new ClipQueue().setRate(0.8)
    expect([audio.playbackRate, audio.defaultPlaybackRate]).toEqual([0.8, 0.8])
  })
})
