// @vitest-environment jsdom
import '../test/failOnConsole'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { initials } from '../components/Avatar'
import { setFetcher, type User } from '../lib/api'
import { setShareFetcher } from '../lib/shareApi'
import { CallRoom } from './CallRoom'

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

const ME: User = { id: 1, name: 'Aryan', language: 'en-IN', voice_id: null }
const COMPANION: User = { id: 9, name: 'Dost (AI)', language: 'hi-IN', voice_id: null }
const member = (user: User, role: string) => ({ user, role, active: true, joined_at: '2026-12-25T10:00:00+00:00' })

const alone = (role = 'host') => ({
  code: 'FAM234',
  status: 'waiting',
  users: [ME],
  members: [member(ME, role)],
  max_members: 8,
  seats_left: 7,
  turns: [],
  ended: false,
  online: [1],
})
const together = {
  ...alone(),
  status: 'active',
  users: [ME, COMPANION],
  members: [member(ME, 'host'), member(COMPANION, 'member')],
  seats_left: 6,
  online: [1, 9],
}

let container: HTMLDivElement
let root: Root
let room: unknown
let invite: () => Promise<Response>
let sent: unknown[]

const flush = () => act(async () => new Promise((r) => setTimeout(r, 0)))
const button = (text: string) =>
  Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes(text)) as HTMLButtonElement | undefined

beforeEach(() => {
  window.matchMedia = vi.fn().mockReturnValue({ matches: false }) as unknown as typeof window.matchMedia
  vi.stubGlobal('WebSocket', FakeSocket)
  HTMLMediaElement.prototype.play = vi.fn(() => Promise.resolve())
  HTMLMediaElement.prototype.pause = vi.fn()
  room = alone()
  sent = []
  setFetcher(async (url, init) => {
    if (!String(url).endsWith('/companion')) return json(200, room)
    sent.push(JSON.parse(String(init?.body)))
    return invite()
  })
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

async function renderCall(withCompanion?: 'hi-IN' | 'ta-IN') {
  await act(async () => {
    root.render(<CallRoom user={ME} code="FAM234" withCompanion={withCompanion} starters={[]} onEnded={() => {}} onLeave={() => {}} />)
  })
  await flush()
}

describe('Dost (AI) on the waiting screen', () => {
  it('joins in the chosen language and shows as here', async () => {
    let answer!: (r: Response) => void
    invite = () => new Promise((r) => (answer = r))
    await renderCall()
    const select = container.querySelector<HTMLSelectElement>('.companion select')!
    expect(select.value).toBe('ta-IN')
    expect(Array.from(select.options).map((o) => o.value)).toContain('en-IN')
    expect(container.textContent).toContain('Dost is an AI. It can look things up on the web. It can make mistakes.')
    act(() => {
      select.value = 'hi-IN'
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await act(async () => button('Talk to Dost')!.click())
    expect(button('Calling Dost…')!.disabled).toBe(true)
    await act(async () => answer(json(200, together)))
    await flush()
    expect(sent).toEqual([{ language: 'hi-IN' }])
    expect(container.querySelector('.call-title strong')?.textContent).toBe('You & Dost (AI)')
    expect(container.textContent).not.toMatch(/offline|reconnecting/i)
    expect(container.querySelector('.companion')).toBeNull()
    expect(initials(COMPANION.name)).toBe('DA')
  })

  it('shows why she could not join, and can be tried again', async () => {
    invite = async () => json(409, { error: { code: 'conflict', message: 'Someone just joined your call' } })
    await renderCall()
    await act(async () => button('Talk to Dost')!.click())
    await flush()
    expect(container.querySelector('.call-notes')?.textContent).toContain('Someone just joined your call')
    expect(button('Talk to Dost')!.disabled).toBe(false)
  })

  it('shows Dost is joining and hides the invite block in demo calls', async () => {
    invite = async () => json(200, together)
    await renderCall('hi-IN')
    expect(container.querySelector('.call-title strong')?.textContent).toBe('Dost is joining')
    expect(container.textContent).not.toContain('Waiting for family')
    expect(container.textContent).not.toContain('Invite family')
    expect(button('Share link')).toBeUndefined()
  })

  it('keeps Waiting for family and the invite block in a normal call', async () => {
    await renderCall()
    expect(container.querySelector('.call-title strong')?.textContent).toBe('Waiting for family')
    expect(container.textContent).toContain('Invite family')
    expect(button('Share link')).toBeTruthy()
  })

  it('is only offered to the host', async () => {
    room = alone('member')
    await renderCall()
    expect(button('Share link')).toBeTruthy()
    expect(container.querySelector('.companion')).toBeNull()
  })
})
