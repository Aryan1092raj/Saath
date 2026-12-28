// @vitest-environment jsdom
import '../test/failOnConsole'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { User } from '../lib/api'
import { formatSlot, type Poll } from '../lib/familyTimeApi'
import { saveSession } from '../lib/session'
import { FamilyTime } from './FamilyTime'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

const user: User = { id: 1, name: 'Aryan', language: 'en-IN', voice_id: null }
// Two days, two half hours each, at noon UTC.
const S = ['2026-12-26T12:00:00+00:00', '2026-12-26T12:30:00+00:00', '2026-12-27T12:00:00+00:00', '2026-12-27T12:30:00+00:00']

let container: HTMLDivElement
let root: Root
let poll: Poll
let groups: { id: number; name: string; member_ids: number[] }[] = []
let sent: { method: string; url: string; body: unknown }[]
let emptyFamily = false

const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 0))))
const button = (text: string) =>
  Array.from(container.querySelectorAll('button')).find((b) => (b.getAttribute('aria-label') ?? b.textContent) === text) as HTMLButtonElement
const cell = (grid: string, slot: string) =>
  container.querySelector(`table[aria-label="${grid}"] [data-slot="${slot}"]`) as HTMLButtonElement
const mine = (slot: string) => cell('Your free times', slot)
const marked = () => S.filter((s) => mine(s).getAttribute('aria-pressed') === 'true')
const press = (el: HTMLElement, key: string, shiftKey = false) =>
  act(() => void el.dispatchEvent(new KeyboardEvent('keydown', { key, shiftKey, bubbles: true, cancelable: true })))
const pointer = (type: string, el: Element, pointerType: string, x = 0, y = 0) =>
  act(() => {
    document.elementFromPoint = () => el
    el.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType, clientX: x, clientY: y }))
  })
/** A real click carries detail 1; one made by Enter or Space carries 0. */
const click = (el: HTMLElement, detail = 1) => act(() => void el.dispatchEvent(new MouseEvent('click', { bubbles: true, detail })))

beforeEach(async () => {
  localStorage.clear()
  saveSession({ token: 'tok', user })
  sent = []
  emptyFamily = false
  poll = {
    id: 7, title: 'Diwali call', mine: true, chosen_slot: null, slots: S, my_slots: [], free: { [S[1]]: [2] },
    members: [{ id: 1, display_name: 'Aryan', answered: false }, { id: 2, display_name: 'Nani', answered: true }],
    best: [{ slot: S[1], count: 1, total: 2, everyone: false }],
  }
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET'
    const body = init.body ? JSON.parse(String(init.body)) : null
    if (method !== 'GET') sent.push({ method, url, body })
    if (url.includes('/users/1/family'))
      return json(200, { family: emptyFamily ? [] : [{ user: { id: 2, name: 'Kamala', language: 'ta-IN', voice_id: null }, nickname: 'Nani', display_name: 'Nani', call_count: 1, starters: [] }] })
    if (url.startsWith('/api/family-groups')) {
      if (method === 'GET') return json(200, { groups })
      if (method === 'DELETE') return json(200, { deleted: true, id: 5 })
      return json(200, { id: 5, ...body })
    }
    if (url === '/api/family-times' && method === 'GET') return json(200, { polls: [poll] })
    if (url.endsWith('/slots')) poll = { ...poll, my_slots: body.slots }
    if (url.endsWith('/choose')) poll = { ...poll, chosen_slot: body.slot }
    return json(200, poll)
  }))
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  act(() => root.render(<FamilyTime user={user} onBack={() => {}} />))
  await settle()
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const openButton = () => button('Add my times: Diwali call') ?? button('See times: Diwali call')

it('shows the poll rows while the list is unknown, then removes them on data or error', async () => {
  act(() => root.unmount())
  root = createRoot(container)
  let release: (response: Response) => void = () => undefined
  let fail = false
  const real = globalThis.fetch as unknown as (url: string, init?: RequestInit) => Promise<Response>
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (url === '/api/family-times' && (init?.method ?? 'GET') === 'GET') {
      if (fail) return json(500, { error: { code: 'internal', message: 'boom' } })
      return new Promise<Response>((resolve) => { release = resolve })
    }
    return real(url, init)
  })
  act(() => root.render(<FamilyTime user={user} onBack={() => {}} />))
  await settle()
  expect(container.querySelector('.plan-list.skeleton-group')).not.toBeNull()
  await act(async () => release(json(200, { polls: [poll] })))
  await settle()
  expect(container.querySelector('.plan-list.skeleton-group')).toBeNull()
  expect(container.textContent).toContain('Diwali call')

  act(() => root.unmount())
  root = createRoot(container)
  fail = true
  act(() => root.render(<FamilyTime user={user} onBack={() => {}} />))
  await settle()
  expect(container.querySelector('.plan-list.skeleton-group')).toBeNull()
  expect(container.textContent).toContain("Your polls didn't load")
})

const open = async () => {
  click(openButton())
  await settle()
}

it('puts one All polls back button beside an opened poll title', async () => {
  await open()
  const back = container.querySelector('button[aria-label="All polls"]') as HTMLButtonElement
  expect(container.querySelectorAll('.back-button')).toHaveLength(1)
  expect(back.closest('.page-head-title-row')).not.toBeNull()
  click(back)
  await settle()
  expect(container.querySelectorAll('.back-button')).toHaveLength(0)
  expect(container.textContent).toContain('Already asked')
})

it('marks a slot by click and by key, then saves only my slots', async () => {
  await open()
  expect(mine(S[0]).getAttribute('aria-label')).toBe(`${formatSlot(S[0])}. I am free`)
  pointer('pointerdown', mine(S[0]), 'mouse')
  pointer('pointerup', mine(S[0]), 'mouse')
  click(mine(S[0]))
  click(mine(S[3]), 0)
  expect(marked()).toEqual([S[0], S[3]])
  click(button('Save my times'))
  await settle()
  expect(sent).toEqual([{ method: 'PUT', url: '/api/family-times/7/slots', body: { slots: [S[0], S[3]] } }])
})

it('offers family invites when no one is connected', async () => {
  emptyFamily = true
  const onAddFamily = vi.fn()
  act(() => root.unmount())
  root = createRoot(container)
  act(() => root.render(<FamilyTime user={user} onBack={() => {}} onAddFamily={onAddFamily} />))
  await settle()
  expect(container.textContent).toContain('Add someone first. Once you connect, you can find a time together.')
  click(button('Invite family'))
  expect(onAddFamily).toHaveBeenCalledOnce()
})

it('paints a block with a mouse drag, once, and the next key press still works', async () => {
  await open()
  pointer('pointerdown', mine(S[0]), 'mouse')
  pointer('pointermove', mine(S[3]), 'mouse')
  expect(marked()).toEqual(S)
  // Going back shrinks the block again.
  pointer('pointermove', mine(S[1]), 'mouse')
  expect(marked()).toEqual([S[0], S[1]])
  pointer('pointerup', mine(S[1]), 'mouse')
  click(mine(S[1]))
  expect(marked()).toEqual([S[0], S[1]])
  click(mine(S[1]), 0)
  expect(marked()).toEqual([S[0]])
})

it('lets a swipe scroll, and paints only after a hold', async () => {
  await open()
  vi.useFakeTimers()
  const touchMove = () => {
    const e = new Event('touchmove', { bubbles: true, cancelable: true })
    mine(S[0]).dispatchEvent(e)
    return e.defaultPrevented
  }
  pointer('pointerdown', mine(S[0]), 'touch')
  pointer('pointermove', mine(S[1]), 'touch', 0, 40)
  act(() => void vi.advanceTimersByTime(500))
  expect(marked()).toEqual([])
  expect(touchMove()).toBe(false)

  pointer('pointerdown', mine(S[0]), 'touch')
  act(() => void vi.advanceTimersByTime(500))
  expect(touchMove()).toBe(true)
  pointer('pointermove', mine(S[1]), 'touch', 0, 40)
  pointer('pointerup', mine(S[1]), 'touch')
  expect(marked()).toEqual([S[0], S[1]])
  expect(touchMove()).toBe(false)
})

it('moves with the arrow keys and copies a mark with Shift', async () => {
  await open()
  expect(container.querySelectorAll('table[aria-label="Your free times"] [tabindex="0"]')).toHaveLength(1)
  act(() => mine(S[0]).focus())
  click(mine(S[0]), 0)
  press(mine(S[0]), 'ArrowRight', true)
  expect(document.activeElement).toBe(mine(S[2]))
  press(mine(S[2]), 'ArrowDown')
  expect(document.activeElement).toBe(mine(S[3]))
  expect(marked()).toEqual([S[0], S[2]])
})

it('shows the count and names in the group grid, and lets the creator choose', async () => {
  await open()
  const group = cell("Everyone's free times", S[1])
  expect(group.textContent).toBe('1')
  expect(group.getAttribute('aria-label')).toBe(`${formatSlot(S[1])}. 1 of 2 is free: Nani`)
  expect(container.textContent).toContain('Not answered yet: Aryan')
  act(() => group.focus())
  click(button('Choose this time'))
  expect(sent).toEqual([])
  click(button('Choose this time'))
  await settle()
  expect(sent).toEqual([{ method: 'POST', url: '/api/family-times/7/choose', body: { slot: S[1] } }])
  expect(container.textContent).toContain('The time is set')
  expect(mine(S[0])).toBeNull()
  expect(button('Add to calendar')).toBeTruthy()
})

it('sends the picked days with the offset of the first one', async () => {
  const days = Array.from(container.querySelectorAll('fieldset')[1].querySelectorAll('button'))
  click(days[1])
  click(days[0])
  const input = container.querySelector('input') as HTMLInputElement
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Birthday')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  act(() => container.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
  await settle()
  const body = sent[0].body as { dates: string[] }
  expect(body).toMatchObject({ title: 'Birthday', start_hour: 17, end_hour: 22, member_ids: [2] })
  expect(body).toHaveProperty('timezone', Intl.DateTimeFormat().resolvedOptions().timeZone)
  expect(body.dates).toHaveLength(2)
  expect(body.dates).toEqual([...body.dates].sort())
})

it('shows the chosen time when saving comes too late', async () => {
  await open()
  click(mine(S[0]), 0)
  poll = { ...poll, chosen_slot: S[1] }
  vi.mocked(fetch).mockResolvedValueOnce(json(409, { error: { code: 'conflict', message: 'A time has already been chosen' } }))
  click(button('Save my times'))
  await settle()
  expect(container.textContent).toContain('A time has already been chosen')
  expect(mine(S[0])).toBeNull()
})

it('saves the picked people as a group, edits it and deletes it', async () => {
  const type = (text: string) =>
    act(() => {
      const input = container.querySelector('.group-edit input') as HTMLInputElement
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
  click(button('Save these as a group'))
  expect(button('Save group').disabled).toBe(true)
  type("Mummy's side")
  press(container.querySelector('.group-edit input') as HTMLElement, 'Enter')
  await settle()
  expect(sent).toEqual([{ method: 'POST', url: '/api/family-groups', body: { name: "Mummy's side", member_ids: [2] } }])

  click(button('Nani'))
  expect(button("Mummy's side (1)").getAttribute('aria-pressed')).toBe('false')
  click(button("Mummy's side (1)"))
  expect(button('Nani').getAttribute('aria-pressed')).toBe('true')

  click(button("Edit Mummy's side"))
  type('Nani only')
  click(button('Save group'))
  await settle()
  expect(sent[1]).toEqual({ method: 'PUT', url: '/api/family-groups/5', body: { name: 'Nani only', member_ids: [2] } })

  click(button('Edit Nani only'))
  click(button('Delete group'))
  expect(sent).toHaveLength(2)
  click(button('Tap again to delete'))
  await settle()
  expect(sent[2].method).toBe('DELETE')
  expect(button('Nani only (1)')).toBeUndefined()
})
