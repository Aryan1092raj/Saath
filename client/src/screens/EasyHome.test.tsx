// @vitest-environment jsdom
import '../test/failOnConsole'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { User } from '../lib/api'
import { saveSession } from '../lib/session'
import { EasyHome } from './EasyHome'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

const nani: User = { id: 1, name: 'Kamala', language: 'ta-IN', voice_id: null }
const person = (id: number, name: string, nickname: string | null = null) => ({
  user: { id, name, language: 'en-IN', voice_id: null },
  nickname,
  display_name: nickname ?? name,
  last_call_at: '2026-12-20T10:00:00+00:00',
  days_since_last_call: 3,
  call_count: 2,
  starters: [],
  unread_notes: 0,
})

type Route = (url: string, init: RequestInit) => Response | Promise<Response> | undefined
let routes: Route[]
let calls: { url: string; init: RequestInit }[]
let container: HTMLDivElement
let root: Root

function serve(extra: Route[] = []) {
  routes = [
    ...extra,
    (url) =>
      url.includes('/family')
        ? json(200, {
            family: [person(2, 'Aryan'), person(3, 'Dost'), person(4, 'Raj', 'Papa'), person(5, 'Asha'), person(6, 'Sita')],
          })
        : undefined,
    (url) =>
      url.endsWith('/notes')
        ? json(200, {
            inbox: [
              {
                id: 7, sender_id: 2, recipient_id: 1, sender: { id: 2, name: 'Aryan', language: 'en-IN', voice_id: null },
                recipient: nani, source_language: 'en-IN', target_language: 'ta-IN', transcript: 'Did you eat?',
                translation: 'சாப்பிட்டீர்களா?', voice: 'cloned', audio_url: '/api/note-audio/7.wav', duration_s: 2,
                created_at: '2026-12-22T10:00:00+00:00', read_at: null, unread: true,
              },
            ],
            sent: [],
            unread: 1,
          })
        : undefined,
    (url) =>
      url.endsWith('/schedules')
        ? json(200, {
            schedules: [],
            shared: [],
            next: { id: 3, mine: false, with_user: { id: 2, name: 'Aryan', language: 'en-IN', voice_id: null },
              display_name: 'Aryan', weekdays: [6], time: '19:00', tz_offset: 330, next_at: '2026-12-27T13:30:00+00:00' },
          })
        : undefined,
  ]
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit = {}) => {
      calls.push({ url, init })
      for (const r of routes) {
        const res = await r(url, init)
        if (res) return res
      }
      return json(404, { error: { code: 'not_found', message: url } })
    }),
  )
}

async function render(props: Partial<Parameters<typeof EasyHome>[0]> = {}) {
  const onEnterCall = vi.fn()
  const onRinging = vi.fn()
  const onOpenSettings = vi.fn()
  await act(async () => {
    root.render(<EasyHome user={nani} onEnterCall={onEnterCall} onRinging={onRinging} onOpenSettings={onOpenSettings} {...props} />)
  })
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0))
  })
  return { onEnterCall, onRinging, onOpenSettings }
}

beforeEach(() => {
  localStorage.clear()
  saveSession({ token: 'tok', user: { id: 1, name: 'Kamala', language: 'ta-IN', voice_id: null } })
  calls = []
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

describe('EasyHome', () => {
  it('shows family tiles skeleton only while the first request is pending', async () => {
    let resolveFamily!: (response: Response) => void
    serve([(url) => url.includes('/family')
      ? new Promise<Response>((resolve) => { resolveFamily = resolve })
      : undefined])
    await render()
    expect(container.querySelector('.skeleton-group')).not.toBeNull()
    await act(async () => resolveFamily(json(200, { family: [person(2, 'Aryan')] })))
    expect(container.querySelector('.skeleton-group')).toBeNull()

    serve([(url) => url.includes('/family') ? Promise.reject(new TypeError('offline')) : undefined])
    await render({ user: { ...nani, id: 8 } })
    expect(container.querySelector('.skeleton-group')).toBeNull()
  })

  it('shows at most four big family tiles with words in her language', async () => {
    serve()
    await render()
    const tiles = container.querySelectorAll('.easy-tile')
    expect(tiles).toHaveLength(4)
    expect(tiles[0].textContent).toContain('Aryan')
    expect(tiles[0].textContent).toContain('Aryan அவர்களை அழைக்கவும்')
    expect(tiles[2].textContent).toContain('Papa')
    expect(container.textContent).not.toContain('Sita')
    expect(container.querySelector('.easy-hello')?.textContent).toBe('வணக்கம்,')
    expect(container.querySelector('.easy-name')?.textContent).toBe('Kamala')
    expect(container.querySelector('.easy-home')?.getAttribute('lang')).toBe('ta')
    // Next planned call and the voice message inbox.
    expect(container.querySelector('.easy-next')?.textContent).toContain('அடுத்த அழைப்பு')
    expect(container.querySelector('.easy-next')?.textContent).toContain('Aryan')
    const note = container.querySelector('.easy-note')
    expect(note?.textContent).toContain('Aryan இடமிருந்து')
    expect(note?.classList.contains('unread')).toBe(true)
    // No 3D canvas or scene in easy mode.
    expect(container.querySelector('canvas')).toBeNull()
  })

  it('one tap on a tile opens a room, rings them and enters the call', async () => {
    serve([
      (url, init) => (url === '/api/rooms' && init.method === 'POST' ? json(200, { code: 'ABC234' }) : undefined),
      (url) =>
        url === '/api/rings'
          ? json(201, { id: 11, status: 'ringing', room_code: 'ABC234', caller: nani,
            callee: { id: 2, name: 'Aryan', language: 'en-IN', voice_id: null }, display_name: 'Aryan', seconds_left: 60 })
          : undefined,
    ])
    const { onEnterCall, onRinging } = await render()
    const first = container.querySelector<HTMLButtonElement>('.easy-tile')!
    await act(async () => {
      first.click()
    })
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0))
    })
    const ringCall = calls.find((c) => c.url === '/api/rings')!
    expect(JSON.parse(String(ringCall.init.body))).toEqual({ to_user_id: 2, room_code: 'ABC234' })
    expect(onRinging).toHaveBeenCalledWith(expect.objectContaining({ id: 11 }), 'Aryan')
    expect(onEnterCall).toHaveBeenCalledWith('ABC234')
  })

  it('still enters the call when the ring cannot be sent', async () => {
    serve([
      (url, init) => (url === '/api/rooms' && init.method === 'POST' ? json(200, { code: 'ABC234' }) : undefined),
      (url) => (url === '/api/rings' ? json(403, { error: { code: 'not_family', message: 'no' } }) : undefined),
    ])
    const { onEnterCall, onRinging } = await render()
    await act(async () => {
      container.querySelector<HTMLButtonElement>('.easy-tile')!.click()
    })
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0))
    })
    expect(onRinging).not.toHaveBeenCalled()
    expect(onEnterCall).toHaveBeenCalledWith('ABC234')
  })

  it('plays a voice message with a big button and marks it heard', async () => {
    serve([(url) => (url.includes('/notes/7/read') ? json(200, {}) : undefined)])
    const play = vi.fn(async () => undefined)
    const pause = vi.fn()
    class FakeAudio {
      onended: (() => void) | null = null
      constructor(readonly src: string) {}
      play = play
      pause = pause
    }
    vi.stubGlobal('Audio', FakeAudio)
    await render()
    const btn = container.querySelector<HTMLButtonElement>('.easy-note')!
    await act(async () => {
      btn.click()
    })
    expect(play).toHaveBeenCalled()
    expect(btn.getAttribute('aria-pressed')).toBe('true')
    expect(calls.some((c) => c.url === '/api/notes/7/read')).toBe(true)
    await act(async () => {
      btn.click()
    })
    expect(pause).toHaveBeenCalled()
    expect(btn.getAttribute('aria-pressed')).toBe('false')
  })

  it('joins with a code and opens settings', async () => {
    serve()
    const { onEnterCall, onOpenSettings } = await render()
    const input = container.querySelector<HTMLInputElement>('#easy-code')!
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    await act(async () => {
      setter.call(input, 'abc-234')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => {
      container.querySelector<HTMLFormElement>('.easy-join')!.requestSubmit()
    })
    expect(onEnterCall).toHaveBeenCalledWith('ABC234')
    await act(async () => {
      container.querySelector<HTMLButtonElement>('.easy-settings')!.click()
    })
    expect(onOpenSettings).toHaveBeenCalled()
  })

  it('says how to start when nobody has been called yet', async () => {
    serve([(url) => (url.includes('/family') ? json(200, { family: [] }) : undefined)])
    await render()
    expect(container.textContent).toContain('ஒருவரை ஒரு முறை அழைத்தால்')
    expect(container.querySelectorAll('.easy-tile')).toHaveLength(0)
  })
})
