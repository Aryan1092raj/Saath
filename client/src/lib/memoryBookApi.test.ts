import '../test/failOnConsole'
import { afterEach, describe, expect, it } from 'vitest'
import { countsText, memoryBookApi, normaliseBook, normaliseItem, normaliseRecap } from './memoryBookApi'
import { setWishesFetcher } from './wishesApi'

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

const nani = { id: 2, name: 'Nani', language: 'ta-IN', voice_id: null }

const bookRaw = {
  total: 3,
  people: [{ user: nani, display_name: 'Nani', count: 3 }],
  available_months: ['2026-12', '2026-11'],
  months: [
    {
      month: '2026-12',
      label: 'December 2026',
      counts: { call: 1, note: 0, letter: 0, photo: 1, wish: 1, care: 0 },
      recap: null,
      items: [
        {
          id: 'wish:4', kind: 'wish', at: '2026-12-20T03:00:00+00:00', month: '2026-12', with_id: 2, with: nani,
          display_name: 'Nani', title: 'Just because wish from Nani', text: 'Thinking of you.', language: 'en-IN',
          meta: { wish_id: 4, occasion: 'just_because', occasion_label: 'Just because', card_line: 'Thinking of you', direction: 'received', audio_url: '/api/wishes/4/audio.wav' },
        },
        {
          id: 'photo:1', kind: 'photo', at: '2026-12-19T03:00:00+00:00', month: '2026-12', with_id: 2, with: nani,
          display_name: 'Nani', title: 'Photo from Nani', text: 'Adhirasam recipe', language: 'en-IN',
          meta: { share_id: 1, image_url: 'javascript:alert(1)', direction: 'received' },
        },
        {
          id: 'call:ABC', kind: 'call', at: '2026-12-18T14:00:00+00:00', with_id: 2, with: nani, display_name: 'Nani',
          title: 'Call with Nani', text: 'Knee and Pongal.', language: 'en-IN', meta: { follow_ups: ['How is the knee?', 3] },
        },
        { id: 'odd', kind: 'gossip', at: '2026-12-01T00:00:00+00:00' },
      ],
    },
    {
      month: '2026-11',
      label: 'November 2026',
      counts: {},
      recap: { month: '2026-11', label: 'November 2026', with_id: null, language: 'en-IN', text: 'A quiet month.', text_en: 'A quiet month.', cached: true, stale: true, audio_url: null },
      items: [],
    },
  ],
}

type Call = { url: string; init?: RequestInit }
let calls: Call[] = []
function route(handler: (url: string) => Response) {
  calls = []
  setWishesFetcher(async (input, init) => {
    calls.push({ url: String(input), init })
    return handler(String(input))
  })
}

afterEach(() => setWishesFetcher((...args) => fetch(...args)))

describe('normalisers', () => {
  it('reads months, items and people, dropping odd rows', () => {
    const book = normaliseBook(bookRaw)
    expect(book.total).toBe(3)
    expect(book.people[0].displayName).toBe('Nani')
    const dec = book.months[0]
    expect(dec.items.map((i) => i.kind)).toEqual(['wish', 'photo', 'call'])
    expect(dec.items[0]).toMatchObject({ cardLine: 'Thinking of you', occasion: 'just_because', audioUrl: '/api/wishes/4/audio.wav', direction: 'received' })
    expect(dec.items[1].imageUrl).toBeNull() // only our own paths
    expect(dec.items[2].followUps).toEqual(['How is the knee?'])
    expect(dec.items[2].month).toBe('2026-12')
    expect(book.months[1].counts.call).toBe(0)
    expect(book.months[1].recap).toMatchObject({ text: 'A quiet month.', stale: true, cached: true })
  })

  it('handles empty answers', () => {
    expect(normaliseBook(null)).toEqual({ total: 0, people: [], availableMonths: [], months: [] })
    expect(normaliseItem({ id: 'x', kind: 'call' })).toBeNull()
    expect(normaliseRecap({ month: '2026-12', text: '  ' })).toBeNull()
  })

  it('writes a month header line', () => {
    expect(countsText({ call: 2, note: 1, letter: 0, photo: 0, wish: 1, care: 1 })).toBe('2 calls · 1 voice note · 1 wish · 1 follow-up')
    expect(countsText({ call: 0, note: 0, letter: 0, photo: 0, wish: 0, care: 0 })).toBe('')
  })
})

describe('endpoints', () => {
  it('asks for the book with filters in the query', async () => {
    route(() => json(200, bookRaw))
    await memoryBookApi.book(1)
    await memoryBookApi.book(1, { withId: 2, month: '2026-12', kinds: ['call', 'wish'] })
    expect(calls[0].url).toMatch(/^\/api\/users\/1\/memory-book\?tz=-?\d+$/)
    const q = new URL(`http://x${calls[1].url}`).searchParams
    expect(q.get('with')).toBe('2')
    expect(q.get('month')).toBe('2026-12')
    expect(q.get('kinds')).toBe('call,wish')
  })

  it('posts a recap request and a listen request', async () => {
    route((url) =>
      json(200, {
        month: '2026-12', label: 'December 2026', text: 'A warm month.', text_en: 'A warm month.', language: 'en-IN',
        audio_url: url.endsWith('/speak') ? '/api/users/1/memory-book/recap/audio.wav?month=2026-12&with=2' : null,
      }),
    )
    const r = await memoryBookApi.recap(1, '2026-12', 2, true)
    expect(r.text).toBe('A warm month.')
    const body = JSON.parse(String(calls[0].init?.body))
    expect(body).toMatchObject({ month: '2026-12', with: 2, refresh: true })
    const l = await memoryBookApi.listen(1, '2026-12', 2)
    expect(l.audioUrl).toContain('/recap/audio.wav')
    expect(calls[1].url).toBe('/api/users/1/memory-book/recap/speak')
  })

  it('errors when a recap or its audio is missing', async () => {
    route(() => json(200, { month: '2026-12', text: 'x', audio_url: null }))
    await expect(memoryBookApi.listen(1, '2026-12')).rejects.toMatchObject({ code: 'unknown' })
    route(() => json(400, { error: { code: 'nothing_to_recap', message: 'Nothing was shared that month' } }))
    await expect(memoryBookApi.recap(1, '2025-01')).rejects.toMatchObject({ serverMessage: 'Nothing was shared that month' })
  })
})
