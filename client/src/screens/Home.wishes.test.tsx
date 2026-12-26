// @vitest-environment jsdom
import '../test/failOnConsole'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setFetcher, type User } from '../lib/api'
import { setFamilyFetcher } from '../lib/familyApi'
import { setCareFetcher } from '../lib/careApi'
import { setWishesFetcher } from '../lib/wishesApi'
import { FamilyPage } from './FamilyPage'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

const me: User = { id: 1, name: 'Aryan', language: 'en-IN', voice_id: null }
const nani = { id: 2, name: 'Nani', language: 'ta-IN', voice_id: null }
const papa = { id: 3, name: 'Papa', language: 'hi-IN', voice_id: null }

let container: HTMLDivElement
let root: Root

const flush = () => act(async () => new Promise((r) => setTimeout(r, 0)))
async function mount(node: React.ReactNode) {
  await act(async () => root.render(node))
  await flush()
}
const button = (text: string) =>
  Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes(text)) as HTMLButtonElement | undefined

const props = {
  user: me,
  onEnterCall: () => undefined,
  onHome: () => undefined,
  onRecordNote: () => undefined,
  onOpenCare: () => undefined,
  onOpenWishes: () => undefined,
  onOpenMemoryBook: () => undefined,
}

beforeEach(() => {
  window.matchMedia = vi.fn().mockReturnValue({ matches: false }) as unknown as typeof window.matchMedia
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  setFetcher(async (url) => json(200, String(url).includes('/calls') ? { calls: [] } : { starters: [] }))
  setFamilyFetcher(async (url) => (String(url).includes('/family') ? json(200, { family: [] }) : json(200, { inbox: [], sent: [], unread: 0 })))
  setCareFetcher(async () => json(200, { open_count: 0, notes: [], by_person: [] }))
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  setFetcher((...args) => fetch(...args))
  setFamilyFetcher((...args) => fetch(...args))
  setCareFetcher((...args) => fetch(...args))
  setWishesFetcher((...args) => fetch(...args))
})

describe('Family wishes card', () => {
  it('lists what is coming up and opens a wish for that person', async () => {
    setWishesFetcher(async () =>
      json(200, {
        upcoming: [
          { occasion: 'birthday', label: 'Birthday', kind: 'personal', date: '2026-12-28', days_until: 5, user: nani, display_name: 'Nani', turning: 78, wished: false },
          { occasion: 'new_year', label: 'New Year', kind: 'festival', date: '2027-01-01', days_until: 9, user: papa, display_name: 'Papa', wished: true },
          { occasion: 'pongal', label: 'Pongal', kind: 'festival', date: '2027-01-14', days_until: 22, approximate: true, user: nani, display_name: 'Nani', wished: false },
          { occasion: 'lohri', label: 'Lohri', kind: 'festival', date: '2027-01-13', days_until: 21, user: papa, display_name: 'Papa', wished: false },
        ],
      }),
    )
    const onOpenWishes = vi.fn()
    const onOpenMemoryBook = vi.fn()
    await mount(<FamilyPage {...props} onOpenWishes={onOpenWishes} onOpenMemoryBook={onOpenMemoryBook} />)
    const card = container.querySelector('.wishes-entry')!
    const rows = Array.from(card.querySelectorAll('.upcoming-list li')).map((li) => li.textContent)
    expect(rows).toHaveLength(3)
    expect(rows[0]).toContain('Wished')
    // Nobody is overdue a call, so the next wish leads the page and is not repeated in the list.
    expect(container.querySelector('.family-next')?.textContent).toContain("Nani's birthday in 5 days (turning 78)")
    expect(rows.join()).not.toContain('birthday')

    await act(async () => button('Send Nani a wish')!.click())
    expect(onOpenWishes).toHaveBeenCalledWith({ userId: 2, occasion: 'birthday' })
    await act(async () => button('Memory book')!.click())
    expect(onOpenMemoryBook).toHaveBeenCalled()
    await act(async () => (card.querySelector('.wishes-entry-any') as HTMLButtonElement).click())
    expect(onOpenWishes).toHaveBeenLastCalledWith()
  })

  it('still offers a wish when nothing is coming up', async () => {
    setWishesFetcher(async () => json(500, { error: { code: 'internal', message: 'x' } }))
    await mount(<FamilyPage {...props} />)
    expect(container.querySelector('.wishes-entry')?.textContent).toContain('send family a warm wish')
  })
})
