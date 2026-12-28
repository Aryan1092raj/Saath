// @vitest-environment jsdom
import '../test/failOnConsole'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setFamilyFetcher } from '../lib/familyApi'
import { setWishesFetcher } from '../lib/wishesApi'
import { Wishes } from './Wishes'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

const me = { id: 1, name: 'Aryan', language: 'en-IN' as const, voice_id: 'v1' }
const nani = { id: 2, name: 'Nani', language: 'ta-IN', voice_id: null }
const papa = { id: 3, name: 'Papa', language: 'hi-IN', voice_id: null }

const draftRaw = {
  id: 5,
  status: 'draft',
  occasion: 'pongal',
  occasion_label: 'Pongal',
  sender_id: 1,
  recipient_id: 2,
  sender: me,
  recipient: nani,
  personal_note: '',
  style: 'classic-colloquial',
  source_language: 'en-IN',
  target_language: 'ta-IN',
  card_line: 'Happy Pongal, Nani!',
  card_line_translation: 'இனிய பொங்கல், பாட்டி!',
  text: 'Happy Pongal, Nani! I hope your knee is better.',
  translation: 'இனிய பொங்கல் பாட்டி! உங்கள் முழங்கால் நலமா?',
  translator: 'mayura',
  fallback: false,
  memories_used: 1,
  voice: null,
  audio_url: null,
  created_at: '2026-12-23T10:00:00+00:00',
  sent_at: null,
  unread: false,
}

const received = {
  ...draftRaw,
  id: 8,
  status: 'sent',
  occasion: 'just_because',
  occasion_label: 'Just because',
  sender_id: 2,
  recipient_id: 1,
  sender: nani,
  recipient: me,
  source_language: 'ta-IN',
  target_language: 'en-IN',
  card_line: 'உன்னை நினைத்தேன்',
  card_line_translation: 'Thinking of you',
  text: 'கண்ணா, உன்னை நினைத்தேன்.',
  translation: 'Dear, I was thinking of you.',
  voice: 'cloned',
  audio_url: '/api/wishes/8/audio.wav',
  sent_at: '2026-12-21T03:00:00+00:00',
  unread: true,
}

const upcomingBody = {
  today: '2026-12-23',
  upcoming: [
    { occasion: 'birthday', label: 'Birthday', kind: 'personal', date: '2026-12-28', days_until: 5, user: nani, display_name: 'Nani', turning: 78, wished: false },
    { occasion: 'pongal', label: 'Pongal', kind: 'festival', date: '2027-01-14', days_until: 22, approximate: true, user: nani, display_name: 'Nani', wished: false },
  ],
}

let container: HTMLDivElement
let root: Root
let emptyFamily = false
let played: string[]
let seen: { url: string; method: string; body: unknown }[]
let box: { inbox: unknown[]; sent: unknown[]; drafts: unknown[]; unread: number }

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
const typeInto = async (el: HTMLInputElement | HTMLTextAreaElement, value: string) => {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

function server(overrides: (url: string, method: string, body: Record<string, unknown>) => Response | null = () => null) {
  setWishesFetcher(async (input, init) => {
    const url = String(input)
    const method = init?.method ?? 'GET'
    const body = init?.body ? JSON.parse(String(init.body)) : {}
    seen.push({ url, method, body })
    const o = overrides(url, method, body)
    if (o) return o
    if (url.startsWith('/api/wishes/occasions')) return json(500, {})
    if (url.includes('/occasions/upcoming')) return json(200, upcomingBody)
    if (url.includes('/family-dates'))
      return json(200, { dates: [{ user: nani, display_name: 'Nani', birthday: { month: 12, day: 28, year: 1948 }, anniversary: null }] })
    if (url.includes('/family/2/dates')) return json(200, { birthday: { month: 1, day: 5, year: null }, anniversary: null })
    if (url.endsWith('/wishes') && method === 'GET') return json(200, box)
    if (url === '/api/wishes' && method === 'POST') return json(200, { ...draftRaw, style: body.style, personal_note: body.note })
    if (url === '/api/wishes/5' && method === 'PATCH')
      return json(200, { ...draftRaw, ...(body.text ? { text: body.text, translation: `[ta] ${body.text}` } : {}), ...(body.style ? { style: body.style } : {}) })
    if (url.endsWith('/5/speak')) return json(200, { audio_url: '/api/wishes/5/audio.wav', voice: 'cloned', cached: false })
    if (url.endsWith('/8/speak')) return json(200, { audio_url: '/api/wishes/8/audio.wav', voice: 'cloned', cached: true })
    if (url.endsWith('/5/send')) return json(200, { ...draftRaw, status: 'sent', voice: 'cloned', audio_url: '/api/wishes/5/audio.wav', sent_at: 'now' })
    if (url.endsWith('/5/regenerate')) return json(200, { ...draftRaw, text: 'A second try, Nani!' })
    if (url.endsWith('/8/read')) return json(200, { ...received, unread: false })
    if (url.startsWith('/api/wishes/5?')) return json(200, { deleted: true })
    return json(404, { error: { code: 'not_found', message: url } })
  })
}

beforeEach(() => {
  window.matchMedia = vi.fn().mockReturnValue({ matches: false }) as unknown as typeof window.matchMedia
  played = []
  seen = []
  emptyFamily = false
  box = { inbox: [received], sent: [], drafts: [], unread: 1 }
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
  setFamilyFetcher(async () =>
    json(200, {
      family: emptyFamily ? [] : [
        { user: nani, nickname: null, display_name: 'Nani', call_count: 3, starters: [] },
        { user: papa, nickname: null, display_name: 'Papa', call_count: 1, starters: [] },
      ],
    }),
  )
  server()
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  setWishesFetcher((...args) => fetch(...args))
  setFamilyFetcher((...args) => fetch(...args))
  vi.unstubAllGlobals()
})

describe('Wishes', () => {
  it('shows the wish card layout while wishes load and removes it for data or an error', async () => {
    let release: (response: Response) => void = () => undefined
    server((url) => url.endsWith('/wishes') ? new Promise<Response>((resolve) => { release = resolve }) as unknown as Response : null)
    await mount(<Wishes user={me} onBack={() => undefined} />)
    await click(button('Received'))
    expect(container.querySelector('.wish-list.skeleton-group')).not.toBeNull()
    await act(async () => release(json(200, { inbox: [received], sent: [], drafts: [], unread: 1 })))
    await flush()
    expect(container.querySelector('.wish-list.skeleton-group')).toBeNull()

    act(() => root.unmount())
    root = createRoot(container)
    server((url) => url.endsWith('/wishes') ? json(500, { error: { code: 'internal', message: 'boom' } }) : null)
    await mount(<Wishes user={me} onBack={() => undefined} />)
    await click(button('Received'))
    expect(container.querySelector('.wish-list.skeleton-group')).toBeNull()
    expect(container.querySelector('.notice')).not.toBeNull()
  })

  it('offers a family invite when no one is connected', async () => {
    emptyFamily = true
    const onAddFamily = vi.fn()
    await mount(<Wishes user={me} onBack={() => undefined} onAddFamily={onAddFamily} />)
    expect(container.textContent).toContain('Add someone first. Send them your link, and once you connect you can wish them.')
    await click(button('Invite family'))
    expect(onAddFamily).toHaveBeenCalledOnce()
  })

  it('writes, edits, previews and sends a wish', async () => {
    await mount(<Wishes user={me} onBack={() => undefined} />)
    const write = button('Write my wish')!
    expect(write.disabled).toBe(true)
    // The occasion grid shows every festival, even when the server list fails.
    expect(container.querySelectorAll('.occasion-card')).toHaveLength(12)

    await click(Array.from(container.querySelectorAll('.letter-to-chip')).find((c) => c.textContent?.includes('Nani')))
    // Upcoming dates for Nani show on the matching occasion cards.
    expect(container.querySelector('.occasion-birthday .occasion-soon')?.textContent).toBe('in 5 days')
    await click(container.querySelector('.occasion-pongal'))
    await typeInto(container.querySelector('#wish-note') as HTMLInputElement, 'See you soon')
    await click(button('Respectful'))
    expect(write.disabled).toBe(false)
    await click(write)

    const post = seen.find((s) => s.url === '/api/wishes' && s.method === 'POST')!
    expect(post.body).toMatchObject({ sender_id: 1, recipient_id: 2, occasion: 'pongal', note: 'See you soon', style: 'formal' })
    const card = container.querySelector('.wish-preview .wish-card')!
    expect(card.querySelector('.wish-card-line')?.textContent).toBe('Happy Pongal, Nani!')
    expect(card.querySelector('.wish-card-other p')?.textContent).toContain('முழங்கால்')
    expect(card.querySelector('.wish-card-other p')?.getAttribute('lang')).toBe('ta')
    expect(container.textContent).toContain('From your last call')

    await click(button('Hear what they hear'))
    expect(played.filter((src) => !src.startsWith('data:'))).toEqual(['/api/wishes/5/audio.wav'])

    await click(button('Edit'))
    await typeInto(container.querySelector('#wish-text') as HTMLTextAreaElement, 'Happy Pongal! Love you.')
    await click(button('Save'))
    const patch = seen.find((s) => s.method === 'PATCH')!
    expect(patch.body).toEqual({ user_id: 1, text: 'Happy Pongal! Love you.' })
    expect(container.querySelector('.wish-card-text')?.textContent).toBe('Happy Pongal! Love you.')

    await click(button('Send to Nani'))
    expect(seen.some((s) => s.url === '/api/wishes/5/send')).toBe(true)
    expect(container.querySelector('.wish-sent')?.textContent).toContain('Sent to Nani')
    expect(container.querySelector('.wish-sent')?.textContent).toContain('in your own voice')
    await click(button('Send another wish'))
    expect(button('Write my wish')).toBeDefined()
  })

  it('starts from a preset and can rewrite, change tone or discard', async () => {
    await mount(<Wishes user={me} onBack={() => undefined} preset={{ userId: 2, occasion: 'birthday' }} />)
    expect(container.querySelector('.letter-to-chip.active')?.textContent).toContain('Nani')
    expect(container.querySelector('.occasion-birthday')?.getAttribute('aria-pressed')).toBe('true')
    await click(button('Write my wish'))
    await click(button('Write it again'))
    expect(container.querySelector('.wish-card-text')?.textContent).toBe('A second try, Nani!')
    await click(container.querySelector('.tone-row.compact')?.querySelectorAll('button')[2])
    expect(seen.find((s) => s.method === 'PATCH')?.body).toEqual({ user_id: 1, style: 'modern-colloquial' })
    await click(button('Discard'))
    expect(seen.some((s) => s.method === 'DELETE' && s.url === '/api/wishes/5?user_id=1')).toBe(true)
    expect(button('Write my wish')).toBeDefined()
  })

  it('suggests what is coming up', async () => {
    await mount(<Wishes user={me} onBack={() => undefined} />)
    const chip = Array.from(container.querySelectorAll('.wish-soon-chip')).find((c) => c.textContent?.includes('birthday'))
    expect(chip?.textContent).toContain("Nani's birthday in 5 days (turning 78)")
    await click(chip)
    expect(container.querySelector('.occasion-birthday')?.getAttribute('aria-pressed')).toBe('true')
    expect(container.querySelector('.letter-to-chip.active')?.textContent).toContain('Nani')
  })

  it('shows received wishes as cards and marks them read when played', async () => {
    await mount(<Wishes user={me} onBack={() => undefined} />)
    await click(button('Received (1)'))
    const card = container.querySelector('.wish-list .wish-card')!
    expect(card.querySelector('.wish-card-line')?.textContent).toBe('Thinking of you')
    expect(card.querySelector('.wish-card-text')?.textContent).toBe('Dear, I was thinking of you.')
    expect(card.querySelector('.unread-dot')).not.toBeNull()
    await click(button('Play'))
    expect(played).toEqual(['/api/wishes/8/audio.wav'])
    expect(seen.some((s) => s.url === '/api/wishes/8/read')).toBe(true)
    expect(button('Received')?.textContent).toBe('Received')
  })

  it('continues a saved draft', async () => {
    box = { inbox: [], sent: [], drafts: [draftRaw], unread: 0 }
    await mount(<Wishes user={me} onBack={() => undefined} />)
    expect(container.querySelector('.wish-drafts')?.textContent).toContain('Pongal wish to Nani')
    await click(button('Continue'))
    expect(container.querySelector('.wish-preview .wish-card-line')?.textContent).toBe('Happy Pongal, Nani!')
  })

  it('edits birthdays with a check on the date', async () => {
    await mount(<Wishes user={me} onBack={() => undefined} />)
    await click(button('Birthdays'))
    const input = container.querySelector('#bday-2') as HTMLInputElement
    expect(input.value).toBe('1948-12-28')
    await typeInto(input, '1948-13-40')
    expect(container.querySelector('.dates-hint')).not.toBeNull()
    expect((container.querySelector('.dates-row button') as HTMLButtonElement).disabled).toBe(true)
    await typeInto(input, '01-05')
    await click(container.querySelector('.dates-row button'))
    const put = seen.find((s) => s.method === 'PUT')!
    expect(put.url).toBe('/api/users/1/family/2/dates')
    expect(put.body).toEqual({ birthday: '01-05', anniversary: null })
    expect(container.querySelector('.upcoming-list')?.textContent).toContain("Nani's birthday in 5 days")
  })

  it('shows a friendly error when a draft fails', async () => {
    server((url, method) =>
      url === '/api/wishes' && method === 'POST' ? json(402, { error: { code: 'out_of_credit', message: 'x' } }) : null,
    )
    await mount(<Wishes user={me} onBack={() => undefined} preset={{ userId: 3, occasion: 'new_year' }} />)
    await click(button('Write my wish'))
    expect(container.querySelector('.notice')?.textContent).toContain('credit')
    expect(button('Write my wish')).toBeDefined()
  })
})
