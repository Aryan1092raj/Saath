// @vitest-environment jsdom
import '../test/failOnConsole'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { User } from '../lib/api'
import { saveSession } from '../lib/session'
import { Schedules, draftProblem } from './Schedules'
import { Settings } from './Settings'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

const me: User = { id: 1, name: 'Aryan', language: 'en-IN', voice_id: null }
const nani = { id: 2, name: 'Kamala', language: 'ta-IN', voice_id: null }
const plan = {
  id: 4, mine: true, with_user: nani, display_name: 'Nani', weekdays: [6], time: '19:00', tz_offset: 330,
  note: 'Knee', next_at: '2026-12-27T13:30:00+00:00', due_now: false, missed: true, starters: [],
}

let list: { schedules: unknown[]; shared: unknown[]; next: unknown }
let calls: { url: string; init: RequestInit }[]
let container: HTMLDivElement
let root: Root

function serve() {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit = {}) => {
      calls.push({ url, init })
      if (url === '/api/family-times') return json(200, { polls: [] })
      if (url.includes('/family'))
        return json(200, { family: [{ user: nani, nickname: 'Nani', display_name: 'Nani', call_count: 1, starters: [] }] })
      if (url === '/api/users/1/schedules' && init.method === 'POST') {
        const body = JSON.parse(String(init.body))
        const made = { ...plan, id: 9, missed: false, weekdays: body.weekdays, time: body.time, note: body.note }
        list = { ...list, schedules: [...list.schedules, made] }
        return json(201, made)
      }
      if (url === '/api/users/1/schedules') return json(200, list)
      if (url === '/api/users/1/schedules/4' && init.method === 'DELETE') return json(200, { deleted: true, id: 4 })
      if (url === '/api/users/1/schedules/4' && init.method === 'PATCH') return json(200, { ...plan, ...JSON.parse(String(init.body)) })
      if (url === '/api/users/1/schedules/4/calendar.ics') return new Response('BEGIN:VCALENDAR\r\n', { status: 200 })
      if (url === '/api/users/1' && init.method === 'PATCH') return json(200, { ...me, easy_mode: JSON.parse(String(init.body)).easy_mode })
      if (url === '/api/auth/sessions') return json(200, { sessions: [] })
      return json(404, { error: { code: 'not_found', message: url } })
    }),
  )
}

const settle = () =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 0))
  })

const button = (text: string) =>
  Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.trim() === text) as HTMLButtonElement

beforeEach(() => {
  localStorage.clear()
  saveSession({ token: 'tok', user: { id: 1, name: 'Aryan', language: 'en-IN', voice_id: null } })
  list = { schedules: [plan], shared: [], next: plan }
  calls = []
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  serve()
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

describe('draftProblem', () => {
  it('checks the form before sending', () => {
    const ok = { withId: '2', days: [6 as const], time: '19:00', note: '' }
    expect(draftProblem(ok, false)).toBeNull()
    expect(draftProblem({ ...ok, withId: '' }, false)).toMatch(/who/)
    expect(draftProblem({ ...ok, withId: '' }, true)).toBeNull()
    expect(draftProblem({ ...ok, days: [] }, false)).toMatch(/day/)
    expect(draftProblem({ ...ok, time: '' }, false)).toMatch(/time/)
    expect(draftProblem({ ...ok, note: 'x'.repeat(121) }, false)).toMatch(/120/)
  })
})

describe('Schedules screen', () => {
  it('shows the plan row layout only while plans are unknown', async () => {
    let release: (response: Response) => void = () => undefined
    let fail = false
    const real = globalThis.fetch as unknown as (url: string, init?: RequestInit) => Promise<Response>
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (url === '/api/users/1/schedules') {
        if (fail) return json(500, { error: { code: 'internal', message: 'boom' } })
        return new Promise<Response>((resolve) => { release = resolve })
      }
      return real(url, init)
    })
    await act(async () => root.render(<Schedules user={me} onBack={vi.fn()} />))
    await settle()
    expect(container.querySelector('.plan-list.skeleton-group')).not.toBeNull()
    await act(async () => release(json(200, { schedules: [plan], shared: [], next: plan })))
    await settle()
    expect(container.querySelector('.plan-list.skeleton-group')).toBeNull()
    expect(container.textContent).toContain('Sun · 19:00 · Knee')

    act(() => root.unmount())
    root = createRoot(container)
    fail = true
    await act(async () => root.render(<Schedules user={me} onBack={vi.fn()} />))
    await settle()
    expect(container.querySelector('.plan-list.skeleton-group')).toBeNull()
    expect(container.textContent).toContain("Your plans didn't load")
  })

  it('lists plans and makes a new one with the chosen days, time and this browser offset', async () => {
    await act(async () => {
      root.render(<Schedules user={me} onBack={vi.fn()} />)
    })
    await settle()
    expect(container.textContent).toContain('Nani')
    expect(container.textContent).toContain('Sun · 19:00 · Knee')
    expect(container.textContent).toContain('Missed last time')

    // Sunday is picked by default; add Wednesday, set 08:30 and a note.
    const wed = container.querySelector<HTMLButtonElement>('button[aria-label="Wednesday"]')!
    await act(async () => wed.click())
    expect(wed.getAttribute('aria-pressed')).toBe('true')
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    const time = container.querySelector<HTMLInputElement>('input[type="time"]')!
    await act(async () => {
      setter.call(time, '08:30')
      time.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => button('Plan this call').click())
    await settle()
    const post = calls.find((c) => c.init.method === 'POST')!
    const body = JSON.parse(String(post.init.body))
    expect(body).toEqual({ with_user_id: 2, weekdays: [2, 6], time: '08:30', tz_offset: -new Date().getTimezoneOffset() || 0, note: null })
    expect(container.textContent).toContain('Planned. Saath will remind you')
  })

  it('starts with the person the last call was with, not the first in the family', async () => {
    const real = globalThis.fetch as unknown as (url: string, init?: RequestInit) => Promise<Response>
    const row = (user: object, name: string) => ({ user, nickname: name, display_name: name, call_count: 1, starters: [] })
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) =>
      url.endsWith('/family') || url.includes('/family?') ? json(200, { family: [row({ ...nani, id: 7 }, 'Papa'), row(nani, 'Nani')] }) : real(url, init),
    )
    await act(async () => {
      root.render(<Schedules user={me} initialWith={2} onBack={vi.fn()} />)
    })
    await settle()
    expect(container.querySelector('select')!.value).toBe('2')
  })

  it('shows loading rows while family loads, not the "call someone first" line', async () => {
    let release: () => void = () => undefined
    const gate = new Promise<void>((r) => (release = r))
    const real = globalThis.fetch as unknown as (url: string, init?: RequestInit) => Promise<Response>
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (url.includes('/family')) await gate
      return real(url, init)
    })
    await act(async () => {
      root.render(<Schedules user={me} onBack={vi.fn()} />)
    })
    await settle()
    expect(container.textContent).toContain('Loading your family…')
    expect(container.textContent).not.toContain('Once you have called someone')
    release()
    await settle()
    await settle()
    expect(container.textContent).not.toContain('Loading your family…')
    expect(container.querySelector('select')).not.toBeNull()
  })

  it('removes a plan and downloads its calendar file', async () => {
    URL.createObjectURL = vi.fn(() => 'blob:x')
    URL.revokeObjectURL = vi.fn()
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined)
    await act(async () => {
      root.render(<Schedules user={me} onBack={vi.fn()} />)
    })
    await settle()
    await act(async () => button('Add to calendar').click())
    await settle()
    expect(click).toHaveBeenCalled()
    expect(container.textContent).toContain('calendar file is downloading')
    await act(async () => button('Remove').click())
    await settle()
    expect(calls.some((c) => c.url === '/api/users/1/schedules/4' && c.init.method === 'DELETE')).toBe(true)
    expect(container.textContent).toContain('No plans yet.')
  })

  it('changes a plan', async () => {
    await act(async () => {
      root.render(<Schedules user={me} onBack={vi.fn()} />)
    })
    await settle()
    await act(async () => button('Change').click())
    expect(container.textContent).toContain('Change the call with Nani')
    await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="Saturday"]')!.click())
    await act(async () => button('Save changes').click())
    await settle()
    const patch = calls.find((c) => c.init.method === 'PATCH')!
    expect(JSON.parse(String(patch.init.body)).weekdays).toEqual([5, 6])
  })
})

describe('Settings: easy mode and reminders', () => {
  it('turns easy mode on through the server and asks for notifications only on a press', async () => {
    const requestPermission = vi.fn(async () => 'granted')
    vi.stubGlobal('Notification', Object.assign(function () {}, { permission: 'default', requestPermission }))
    const onEasyChange = vi.fn()
    await act(async () => {
      root.render(
        <Settings
          user={me}
          theme={{ colour: 'ember', mode: 'dark' }}
          onThemeChange={vi.fn()}
          onUserChange={vi.fn()}
          onRedoVoice={vi.fn()}
          onSignedOut={vi.fn()}
          onBack={vi.fn()}
          easy={false}
          onEasyChange={onEasyChange}
          onOpenSchedules={vi.fn()}
        />,
      )
    })
    await settle()
    expect(requestPermission).not.toHaveBeenCalled()
    const label = Array.from(container.querySelectorAll('label')).find((l) => l.textContent?.includes('Easy mode'))!
    const box = label.querySelector<HTMLInputElement>('input[type="checkbox"]')!
    await act(async () => box.click())
    await settle()
    expect(JSON.parse(String(calls.find((c) => c.url === '/api/users/1')!.init.body))).toEqual({ easy_mode: true })
    expect(onEasyChange).toHaveBeenCalledWith(true)

    await act(async () => button('Allow reminders').click())
    await settle()
    expect(requestPermission).toHaveBeenCalledTimes(1)
    expect(container.textContent).toContain('On. Saath also shows a reminder')
  })
})
