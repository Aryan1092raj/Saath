// @vitest-environment jsdom
import '../test/failOnConsole'
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setCareFetcher } from '../lib/careApi'
import { setFamilyFetcher } from '../lib/familyApi'
import { setFetcher } from '../lib/api'
import { Chats } from './Chats'
import { Contacts } from './Contacts'
import { setWishesFetcher } from '../lib/wishesApi'
import type { User } from '../lib/api'
import { Care } from './Care'
import { Notes } from './Notes'
import { Letters } from './Letters'
import { MemoryBook } from './MemoryBook'
import { Wishes } from './Wishes'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

const me: User = { id: 1, name: 'Aryan', language: 'en-IN', voice_id: null }
const nani = { id: 2, name: 'Nani', language: 'ta-IN', voice_id: null }

let container: HTMLDivElement
let root: Root
/** While true every request fails as if offline. */
let offline = true

const flush = () => act(async () => new Promise((r) => setTimeout(r, 0)))

async function mount(node: ReactNode) {
  await act(async () => root.render(node))
  await flush()
}

const failing =
  (ok: (url: string) => Response) =>
  async (input: RequestInfo | URL): Promise<Response> => {
    if (offline) throw new TypeError('Failed to fetch')
    return ok(String(input))
  }

async function retry() {
  const btn = container.querySelector<HTMLButtonElement>('.notice-retry')
  expect(btn, 'a Try again button').not.toBeNull()
  offline = false
  await act(async () => btn!.click())
  await flush()
}

beforeEach(() => {
  offline = true
  window.matchMedia = vi.fn().mockReturnValue({ matches: false }) as unknown as typeof window.matchMedia
  HTMLMediaElement.prototype.pause = vi.fn()
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  setFamilyFetcher(failing((u) => (u.includes('/family') ? json(200, { family: [] }) : json(200, { inbox: [], sent: [], unread: 0 }))))
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  setFamilyFetcher((...a) => fetch(...a))
  setFetcher((...a) => fetch(...a))
  setCareFetcher((...a) => fetch(...a))
  setWishesFetcher((...a) => fetch(...a))
})

describe('screen skeletons', () => {
  it('Chats: skeleton leaves after data and after an error', async () => {
    let resolveChats!: (response: Response) => void
    setFetcher(async (url) => String(url).endsWith('/chats')
      ? new Promise<Response>((resolve) => { resolveChats = resolve })
      : json(200, { family: [] }))
    await mount(<Chats user={me} onOpenFamily={() => undefined} />)
    expect(container.querySelector('.skeleton-group')).not.toBeNull()
    await act(async () => resolveChats(json(200, { chats: [] })))
    await flush()
    expect(container.querySelector('.skeleton-group')).toBeNull()

    setFetcher(async (url) => {
      if (String(url).endsWith('/chats')) throw new TypeError('offline')
      return json(200, { family: [] })
    })
    await mount(<Chats user={{ ...me, id: 8 }} onOpenFamily={() => undefined} />)
    await flush()
    expect(container.querySelector('.skeleton-group')).toBeNull()
  })

  it('Contacts: skeleton leaves after data and after an error', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json(200, { outgoing: [] })))
    let resolveFamily!: (response: Response) => void
    setFamilyFetcher((url) => String(url).includes('/family')
      ? new Promise<Response>((resolve) => { resolveFamily = resolve })
      : Promise.resolve(json(200, { outgoing: [] })))
    await mount(<Contacts user={me} onLinkUsed={() => undefined} onOpenChats={() => undefined}
      onEnterCall={() => undefined} onLetter={() => undefined} onPlan={() => undefined} />)
    expect(container.querySelector('.skeleton-group')).not.toBeNull()
    await act(async () => resolveFamily(json(200, { family: [] })))
    await flush()
    expect(container.querySelector('.skeleton-group')).toBeNull()

    setFamilyFetcher(async () => { throw new TypeError('offline') })
    await mount(<Contacts user={{ ...me, id: 9 }} onLinkUsed={() => undefined} onOpenChats={() => undefined}
      onEnterCall={() => undefined} onLetter={() => undefined} onPlan={() => undefined} />)
    await flush()
    expect(container.querySelector('.skeleton-group')).toBeNull()
  })
})

describe('a list that fails to load says so and can be loaded again', () => {
  it('Care: no "all clear" while offline', async () => {
    setCareFetcher(failing(() => json(200, { user_id: 1, open_count: 0, notes: [], by_person: [] })))
    await mount(<Care user={me} onBack={() => undefined} />)
    expect(container.textContent).toContain("Care notes didn't load")
    expect(container.textContent).not.toContain('All clear')
    await retry()
    expect(container.textContent).toContain('All clear')
    expect(container.querySelector('[role="alert"]')).toBeNull()
  })

  it('Notes: no "No notes yet" while offline', async () => {
    await mount(<Notes user={me} onBack={() => undefined} onRecord={() => undefined} />)
    expect(container.textContent).toContain("Your voice notes didn't load")
    expect(container.textContent).not.toContain('No notes yet')
    await retry()
    expect(container.textContent).toContain('No notes yet')
  })

  it('Letters: no empty inbox while offline', async () => {
    setCareFetcher(failing(() => json(200, { inbox: [], sent: [], unread: 0 })))
    await mount(<Letters user={me} onBack={() => undefined} />)
    expect(container.textContent).toContain("Your letters didn't load")
    expect(container.textContent).not.toContain('No letters yet')
    await retry()
    expect(container.textContent).toContain('No letters yet')
  })

  it('Memory book: no "Nothing here yet" while offline', async () => {
    setWishesFetcher(
      failing(() =>
        json(200, { user_id: 1, total: 0, people: [{ user: nani, display_name: 'Nani', count: 0 }], available_months: [], months: [] }),
      ),
    )
    await mount(<MemoryBook user={me} onBack={() => undefined} />)
    expect(container.textContent).toContain("Your memory book didn't open")
    expect(container.textContent).not.toContain('Nothing here yet')
    await retry()
    expect(container.textContent).toContain('Nothing here yet')
  })

  it('Wishes: received list and family say they did not load', async () => {
    setWishesFetcher(
      failing((u) =>
        u.includes('/wishes/occasions')
          ? json(200, { occasions: [], styles: [] })
          : u.includes('/upcoming')
            ? json(200, { today: '2026-12-23', upcoming: [] })
            : json(200, { inbox: [], sent: [], drafts: [], unread: 0 }),
      ),
    )
    await mount(<Wishes user={me} onBack={() => undefined} />)
    expect(container.textContent).toContain("Your family list didn't load")
    const received = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find((b) =>
      b.textContent?.startsWith('Received'),
    )!
    await act(async () => received.click())
    expect(container.textContent).toContain("Your wishes didn't load")
    expect(container.textContent).not.toContain('No wishes yet')
    await retry()
    expect(container.textContent).toContain('No wishes yet')
  })
})
