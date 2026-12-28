// @vitest-environment jsdom
import '../test/failOnConsole'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setWishesFetcher } from '../lib/wishesApi'
import { MemoryBook } from './MemoryBook'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

const me = { id: 1, name: 'Aryan', language: 'en-IN' as const, voice_id: null }
const nani = { id: 2, name: 'Nani', language: 'ta-IN', voice_id: null }
const papa = { id: 3, name: 'Papa', language: 'hi-IN', voice_id: null }

function book(withId: string | null, recap: unknown = null) {
  const items = [
    {
      id: 'wish:4', kind: 'wish', at: '2026-12-20T03:00:00+00:00', month: '2026-12', with_id: 2, with: nani, display_name: 'Nani',
      title: 'Just because wish from Nani', text: 'I was thinking of you.', language: 'en-IN',
      meta: { occasion: 'just_because', card_line: 'Thinking of you', direction: 'received', audio_url: '/api/wishes/4/audio.wav' },
    },
    {
      id: 'photo:1', kind: 'photo', at: '2026-12-19T03:00:00+00:00', month: '2026-12', with_id: 2, with: nani, display_name: 'Nani',
      title: 'Photo from Nani', text: 'Adhirasam: rice flour, jaggery', language: 'en-IN', meta: { image_url: null },
    },
    {
      id: 'letter:2', kind: 'letter', at: '2026-12-12T05:00:00+00:00', month: '2026-12', with_id: 3, with: papa, display_name: 'Papa',
      title: 'Letter to Papa', text: 'Dear Papa, exams went well.', language: 'en-IN', meta: { direction: 'sent' },
    },
    {
      id: 'care:7', kind: 'care', at: '2026-12-11T09:00:00+00:00', month: '2026-12', with_id: 2, with: nani, display_name: 'Nani',
      title: 'Followed up with Nani', text: 'Nani mentioned a health problem or pain', language: 'en-IN', meta: { label: 'Health' },
    },
  ].filter((i) => withId === null || String(i.with_id) === withId)
  return {
    total: items.length + 1,
    people: [
      { user: nani, display_name: 'Nani', count: 4 },
      { user: papa, display_name: 'Papa', count: 1 },
    ],
    available_months: ['2026-12', '2026-11'],
    months: [
      { month: '2026-12', label: 'December 2026', counts: { call: 0, note: 0, letter: withId === '2' ? 0 : 1, photo: 1, wish: 1, care: 1 }, recap, items },
      {
        month: '2026-11', label: 'November 2026', counts: { call: 1 }, recap: null,
        items: [{ id: 'call:A', kind: 'call', at: '2026-11-05T14:30:00+00:00', with_id: 2, with: nani, display_name: 'Nani', title: 'Call with Nani', text: 'The adhirasam recipe.', language: 'en-IN', meta: { follow_ups: ['How long do you soak the rice?'] } }],
      },
    ],
  }
}

let container: HTMLDivElement
let root: Root
let played: string[]
let seen: { url: string; method: string; body: Record<string, unknown> }[]
let firstRecap: unknown = null

const flush = () => act(async () => new Promise((r) => setTimeout(r, 0)))
async function mount(node: React.ReactNode) {
  await act(async () => root.render(node))
  await flush()
}
const button = (text: string) =>
  Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes(text)) as HTMLButtonElement | undefined
const click = async (el: Element | undefined | null) => {
  expect(el).toBeTruthy()
  await act(async () => (el as HTMLElement).click())
  await flush()
}

beforeEach(() => {
  window.matchMedia = vi.fn().mockReturnValue({ matches: false }) as unknown as typeof window.matchMedia
  played = []
  seen = []
  firstRecap = null
  vi.stubGlobal(
    'Audio',
    class {
      onended: (() => void) | null = null
      onerror: (() => void) | null = null
      constructor(public src: string) {}
      play() {
        played.push(this.src)
        return Promise.resolve()
      }
      pause() {}
    },
  )
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  setWishesFetcher(async (input, init) => {
    const url = String(input)
    const method = init?.method ?? 'GET'
    const body = init?.body ? JSON.parse(String(init.body)) : {}
    seen.push({ url, method, body })
    if (url.includes('/memory-book?')) {
      const q = new URL(`http://x${url}`).searchParams
      return json(200, book(q.get('with'), firstRecap))
    }
    const recap = {
      month: body.month, label: 'December 2026', with_id: body.with, language: 'en-IN',
      text: 'December was full of Nani: a wish, her recipe, and a check on her knee.',
      text_en: 'December was full of Nani.', cached: false, stale: false, audio_url: null,
    }
    if (url.endsWith('/memory-book/recap')) return json(200, recap)
    if (url.endsWith('/memory-book/recap/speak'))
      return json(200, { ...recap, audio_url: `/api/users/1/memory-book/recap/audio.wav?month=${body.month}&with=${body.with}` })
    return json(404, { error: { code: 'not_found', message: url } })
  })
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  setWishesFetcher((...args) => fetch(...args))
  vi.unstubAllGlobals()
})

describe('MemoryBook', () => {
  it('shows the month and timeline layout until the first book arrives, then removes it on data or error', async () => {
    let release: (response: Response) => void = () => undefined
    setWishesFetcher(async () => new Promise<Response>((resolve) => { release = resolve }))
    await mount(<MemoryBook user={me} onBack={() => undefined} />)
    expect(container.querySelector('.book-loading.skeleton-group')).not.toBeNull()
    await act(async () => release(json(200, book(null))))
    await flush()
    expect(container.querySelector('.book-loading.skeleton-group')).toBeNull()

    act(() => root.unmount())
    root = createRoot(container)
    setWishesFetcher(async () => json(500, { error: { code: 'internal', message: 'boom' } }))
    await mount(<MemoryBook user={me} onBack={() => undefined} />)
    expect(container.querySelector('.book-loading.skeleton-group')).toBeNull()
    expect(container.querySelector('.notice')).not.toBeNull()
  })

  it('shows months with every kind of memory', async () => {
    await mount(<MemoryBook user={me} onBack={() => undefined} />)
    const months = container.querySelectorAll('.book-month')
    expect(months).toHaveLength(2)
    expect(months[0].querySelector('h2')?.textContent).toBe('December 2026')
    expect(months[0].querySelector('.book-month-head .mono')?.textContent).toBe('1 letter · 1 photo · 1 wish · 1 follow-up')
    const titles = Array.from(months[0].querySelectorAll('.book-item-title')).map((h) => h.textContent)
    expect(titles).toEqual(['Just because wish from Nani', 'Photo from Nani', 'Letter to Papa', 'Followed up with Nani'])
    expect(months[0].querySelector('.book-card-line')?.textContent).toBe('Thinking of you')
    expect(months[0].querySelector('.book-thumb.placeholder')).not.toBeNull()
    expect(months[1].querySelector('.book-follow')?.textContent).toContain('How long do you soak the rice?')
    // Semantic markup: each memory is an article inside an ordered list.
    expect(months[0].querySelectorAll('ol.book-timeline > li > article')).toHaveLength(4)

    await click(button('Play'))
    expect(played).toEqual(['/api/wishes/4/audio.wav'])
  })

  it('filters by person and writes that month’s recap, then reads it aloud', async () => {
    await mount(<MemoryBook user={me} onBack={() => undefined} />)
    await click(Array.from(container.querySelectorAll('.book-filter button')).find((b) => b.textContent?.includes('Nani')))
    const last = seen.filter((s) => s.url.includes('/memory-book?')).pop()!
    expect(new URL(`http://x${last.url}`).searchParams.get('with')).toBe('2')
    expect(container.textContent).not.toContain('Letter to Papa')

    await click(button('This month: December with Nani'))
    const post = seen.find((s) => s.url.endsWith('/memory-book/recap'))!
    expect(post.body).toMatchObject({ month: '2026-12', with: '2', refresh: false })
    expect(container.querySelector('.book-recap p')?.textContent).toContain('December was full of Nani')

    await click(button('Listen'))
    expect(seen.some((s) => s.url.endsWith('/recap/speak'))).toBe(true)
    expect(played.filter((src) => !src.startsWith('data:'))).toEqual(['/api/users/1/memory-book/recap/audio.wav?month=2026-12&with=2'])

    await click(button('Everyone'))
    expect(container.textContent).toContain('Letter to Papa')
  })

  it('shows a cached recap and offers to update it when stale', async () => {
    firstRecap = { month: '2026-12', label: 'December 2026', language: 'en-IN', text: 'An older recap.', cached: true, stale: true, audio_url: null }
    await mount(<MemoryBook user={me} onBack={() => undefined} />)
    expect(container.querySelector('.book-recap p')?.textContent).toBe('An older recap.')
    await click(button('Update it'))
    expect(seen.find((s) => s.url.endsWith('/memory-book/recap'))?.body).toMatchObject({ refresh: true })
  })

  it('shows an empty book and errors kindly', async () => {
    setWishesFetcher(async () => json(200, { total: 0, people: [], months: [] }))
    await mount(<MemoryBook user={me} onBack={() => undefined} />)
    expect(container.textContent).toContain('Nothing here yet')
    act(() => root.unmount())
    root = createRoot(container)
    setWishesFetcher(async () => json(500, { error: { code: 'internal', message: 'boom' } }))
    await mount(<MemoryBook user={me} onBack={() => undefined} />)
    expect(container.querySelector('.notice')).not.toBeNull()
  })
})
