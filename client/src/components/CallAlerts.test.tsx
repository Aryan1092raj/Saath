// @vitest-environment jsdom
import '../test/failOnConsole'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { User } from '../lib/api'
import { saveSession } from '../lib/session'
import { CallAlerts, RING_POLL_MS } from './CallAlerts'
import { IncomingCall } from './IncomingCall'
import { OutgoingRing, OUTGOING_POLL_MS } from './OutgoingRing'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

const me: User = { id: 1, name: 'Kamala', language: 'hi-IN', voice_id: null }
const aryan = { id: 2, name: 'Aryan', language: 'en-IN', voice_id: null }
const ringBody = (status = 'ringing', id = 11) => ({
  id, status, room_code: 'ABC234', caller: aryan, callee: me, display_name: 'Aryan', seconds_left: 58,
})

let rings: unknown[]
let schedules: unknown
let calls: { url: string; init: RequestInit }[]
let container: HTMLDivElement
let root: Root

function serve(extra: (url: string, init: RequestInit) => Response | undefined = () => undefined) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit = {}) => {
      calls.push({ url, init })
      const res = extra(url, init)
      if (res) return res
      if (url === '/api/users/1/rings') return json(200, { rings, poll_ms: 5000 })
      if (url === '/api/users/1/schedules') return json(200, schedules)
      if (/\/api\/rings\/\d+\/(accept|decline|cancel)$/.test(url)) {
        const status = url.endsWith('accept') ? 'accepted' : url.endsWith('decline') ? 'declined' : 'cancelled'
        return json(200, ringBody(status))
      }
      return json(404, { error: { code: 'not_found', message: url } })
    }),
  )
}

const flush = () =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(0)
  })

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
  localStorage.clear()
  saveSession({ token: 'tok', user: { id: 1, name: 'Kamala', language: 'hi-IN', voice_id: null } })
  rings = []
  schedules = { schedules: [], shared: [], next: null }
  calls = []
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('incoming calls', () => {
  it('polls, shows the full-screen card in her language, and accept joins the room', async () => {
    serve()
    const onJoin = vi.fn()
    await act(async () => {
      root.render(<CallAlerts user={me} active onJoin={onJoin} />)
    })
    await flush()
    expect(container.querySelector('.incoming')).toBeNull()

    rings = [ringBody()]
    await act(async () => {
      await vi.advanceTimersByTimeAsync(RING_POLL_MS)
    })
    const card = container.querySelector('[role="alertdialog"]')!
    expect(card).not.toBeNull()
    expect(card.textContent).toContain('Aryan का फ़ोन आ रहा है')
    expect(card.getAttribute('aria-modal')).toBe('true')
    const accept = container.querySelector<HTMLButtonElement>('.incoming-btn.accept')!
    expect(accept.textContent).toContain('उठाएँ')
    expect(document.activeElement).toBe(accept)

    await act(async () => {
      accept.click()
    })
    await flush()
    expect(calls.some((c) => c.url === '/api/rings/11/accept' && c.init.method === 'POST')).toBe(true)
    expect(onJoin).toHaveBeenCalledWith('ABC234')
    expect(container.querySelector('.incoming')).toBeNull()
  })

  it('decline tells the caller and the card does not come back on the next poll', async () => {
    serve()
    rings = [ringBody()]
    await act(async () => {
      root.render(<CallAlerts user={me} active onJoin={vi.fn()} />)
    })
    await flush()
    await act(async () => {
      container.querySelector<HTMLButtonElement>('.incoming-btn.decline')!.click()
    })
    await flush()
    expect(calls.some((c) => c.url === '/api/rings/11/decline')).toBe(true)
    // The server may still list it for a moment; this tab already said no.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(RING_POLL_MS)
    })
    expect(container.querySelector('.incoming')).toBeNull()
  })

  it('Escape declines', async () => {
    serve()
    const onDecline = vi.fn()
    await act(async () => {
      root.render(
        <IncomingCall
          ring={{ id: 3, status: 'ringing', roomCode: 'ABC234', caller: aryan as User, callee: me, displayName: 'Aryan', secondsLeft: 30 }}
          lang="en-IN"
          onAccept={vi.fn()}
          onDecline={onDecline}
        />,
      )
    })
    const card = container.querySelector('.incoming')!
    await act(async () => {
      card.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(onDecline).toHaveBeenCalled()
    expect(card.textContent).toContain('Aryan is calling')
    expect(card.textContent).toContain('30s')
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000)
    })
    expect(card.textContent).toContain('28s')
  })

  it('does not poll during a call', async () => {
    serve()
    rings = [ringBody()]
    await act(async () => {
      root.render(<CallAlerts user={me} active={false} onJoin={vi.fn()} />)
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(RING_POLL_MS * 2)
    })
    expect(calls.filter((c) => c.url.endsWith('/rings'))).toHaveLength(0)
    expect(container.querySelector('.incoming')).toBeNull()
  })
})

describe('reminders', () => {
  const plan = {
    id: 4, mine: true, with_user: aryan, display_name: 'Aryan', weekdays: [6], time: '19:00', tz_offset: 330,
    note: 'Ask about exams', starters: ['How was the exam?'],
  }

  it('shows from five minutes before the planned time, with starters, and "Call now" rings', async () => {
    // Sunday 27 Dec 2026, 18:50 IST.
    vi.setSystemTime(new Date(Date.UTC(2026, 11, 27, 13, 20)))
    schedules = { schedules: [plan], shared: [], next: null }
    serve((url, init) => {
      if (url === '/api/rooms' && init.method === 'POST') return json(200, { code: 'ROOM22' })
      if (url === '/api/rings') return json(201, { ...ringBody(), room_code: 'ROOM22', display_name: 'Aryan' })
      return undefined
    })
    const notified: string[] = []
    class FakeNotification {
      static permission = 'granted'
      constructor(title: string) {
        notified.push(title)
      }
    }
    vi.stubGlobal('Notification', FakeNotification)
    const onJoin = vi.fn()
    const onRinging = vi.fn()
    await act(async () => {
      root.render(<CallAlerts user={me} active onJoin={onJoin} onRinging={onRinging} />)
    })
    await flush()
    expect(container.querySelector('.reminder-card')).toBeNull()

    // 18:56 IST: inside the window (checked every 30 s).
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6 * 60_000)
    })
    const card = container.querySelector('.reminder-card')!
    expect(card.textContent).toContain('Aryan को कॉल करने का समय')
    expect(card.textContent).toContain('Ask about exams')
    expect(card.textContent).toContain('How was the exam?')
    expect(notified).toEqual(['Aryan को कॉल करने का समय'])

    await act(async () => {
      Array.from(card.querySelectorAll('button')).find((b) => b.textContent?.includes('अभी कॉल करें'))!.click()
    })
    await flush()
    expect(JSON.parse(String(calls.find((c) => c.url === '/api/rings')!.init.body))).toEqual({ to_user_id: 2, room_code: 'ROOM22' })
    expect(onRinging).toHaveBeenCalled()
    expect(onJoin).toHaveBeenCalledWith('ROOM22')
    expect(container.querySelector('.reminder-card')).toBeNull()
  })

  it('goes away after the window, and "Not now" keeps it away', async () => {
    vi.setSystemTime(new Date(Date.UTC(2026, 11, 27, 13, 28)))
    schedules = { schedules: [], shared: [plan], next: null }
    serve()
    vi.stubGlobal('Notification', class {
      static permission = 'default'
      constructor() {
        throw new Error('must not notify without permission')
      }
    })
    await act(async () => {
      root.render(<CallAlerts user={me} active onJoin={vi.fn()} />)
    })
    await flush()
    expect(container.querySelector('.reminder-card')).not.toBeNull()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(8 * 60_000) // 13:36 UTC, past +5 min
    })
    expect(container.querySelector('.reminder-card')).toBeNull()

    // Back inside a window (next week) and dismissed: stays dismissed.
    vi.setSystemTime(new Date(Date.UTC(2027, 0, 3, 13, 29)))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000)
    })
    const notNow = Array.from(container.querySelectorAll('.reminder-card button')).find((b) => b.textContent?.includes('अभी नहीं'))
    expect(notNow).toBeDefined()
    await act(async () => {
      ;(notNow as HTMLButtonElement).click()
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000)
    })
    expect(container.querySelector('.reminder-card')).toBeNull()
  })
})

describe('outgoing ring banner', () => {
  it('says ringing, then that they are busy, then goes', async () => {
    let status = 'ringing'
    serve((url) => (url === '/api/rings/11' ? json(200, ringBody(status)) : undefined))
    const onDone = vi.fn()
    await act(async () => {
      root.render(
        <OutgoingRing
          ring={{ id: 11, status: 'ringing', roomCode: 'ABC234', caller: me, callee: aryan as User, displayName: 'Aryan', secondsLeft: 60 }}
          name="Nani"
          lang="en-IN"
          onDone={onDone}
        />,
      )
    })
    expect(container.textContent).toContain('Calling Nani…')
    status = 'declined'
    await act(async () => {
      await vi.advanceTimersByTimeAsync(OUTGOING_POLL_MS)
    })
    expect(container.textContent).toContain("Nani can't talk right now.")
    await act(async () => {
      await vi.advanceTimersByTimeAsync(7000)
    })
    expect(onDone).toHaveBeenCalled()
  })

  it('"End" cancels', async () => {
    serve((url) => (url === '/api/rings/11' ? json(200, ringBody()) : undefined))
    await act(async () => {
      root.render(
        <OutgoingRing
          ring={{ id: 11, status: 'ringing', roomCode: 'ABC234', caller: me, callee: aryan as User, displayName: 'Aryan', secondsLeft: 60 }}
          name="Nani"
          lang="en-IN"
          onDone={vi.fn()}
        />,
      )
    })
    await act(async () => {
      Array.from(container.querySelectorAll('button')).find((b) => b.textContent === 'End')!.click()
    })
    await flush()
    expect(calls.some((c) => c.url === '/api/rings/11/cancel')).toBe(true)
  })
})
