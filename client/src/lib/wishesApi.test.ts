import '../test/failOnConsole'
import { afterEach, describe, expect, it } from 'vitest'
import {
  DEFAULT_OCCASIONS,
  groupUpcoming,
  normaliseDate,
  normaliseUpcoming,
  normaliseWish,
  normaliseWishBox,
  occasionLabel,
  setWishesFetcher,
  upcomingText,
  validDateValue,
  whenText,
  wishesApi,
} from './wishesApi'
import { ApiError } from './api'

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

const nani = { id: 2, name: 'Nani', language: 'ta-IN', voice_id: null }
const me = { id: 1, name: 'Aryan', language: 'en-IN', voice_id: 'v1' }

const wishRaw = {
  id: 5,
  status: 'draft',
  occasion: 'pongal',
  occasion_label: 'Pongal',
  sender_id: 1,
  recipient_id: 2,
  sender: me,
  recipient: nani,
  personal_note: 'see you soon',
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

type Call = { url: string; init?: RequestInit }
let calls: Call[] = []

function route(handler: (url: string, init?: RequestInit) => Response) {
  calls = []
  setWishesFetcher(async (input, init) => {
    const url = String(input)
    calls.push({ url, init })
    return handler(url, init)
  })
}

const bodyOf = (c: Call) => JSON.parse(String(c.init?.body ?? '{}'))

afterEach(() => setWishesFetcher((...args) => fetch(...args)))

describe('normalisers', () => {
  it('reads a wish and keeps only our own audio paths', () => {
    const w = normaliseWish({ ...wishRaw, audio_url: 'https://evil.example/x.wav' })!
    expect(w.occasionLabel).toBe('Pongal')
    expect(w.cardLineTranslation).toBe('இனிய பொங்கல், பாட்டி!')
    expect(w.memoriesUsed).toBe(1)
    expect(w.audioUrl).toBeNull()
    expect(normaliseWish({ ...wishRaw, audio_url: '/api/wishes/5/audio.wav' })!.audioUrl).toBe('/api/wishes/5/audio.wav')
  })

  it('falls back for odd fields and drops broken rows', () => {
    const w = normaliseWish({ id: 1, text: 'hi', translation: 'hi', style: 'shouty', occasion: 'durga_puja' })!
    expect(w.style).toBe('classic-colloquial')
    expect(w.occasionLabel).toBe('Durga Puja')
    expect(w.cardLineTranslation).toBe('')
    expect(normaliseWish({ id: 'x' })).toBeNull()
    const box = normaliseWishBox({ inbox: [{ ...wishRaw, status: 'sent', unread: true }, null], drafts: 'nope' })
    expect(box.inbox).toHaveLength(1)
    expect(box.drafts).toEqual([])
    expect(box.unread).toBe(1)
  })

  it('reads dates and upcoming entries', () => {
    expect(normaliseDate({ month: 1, day: 5, year: 1948 })).toEqual({ month: 1, day: 5, year: 1948, value: '1948-01-05' })
    expect(normaliseDate({ month: 2, day: 29, year: null })!.value).toBe('02-29')
    expect(normaliseDate({ month: 13, day: 1 })).toBeNull()
    const u = normaliseUpcoming({
      occasion: 'birthday',
      label: 'Birthday',
      kind: 'personal',
      date: '2026-12-28',
      days_until: 5,
      user: nani,
      display_name: 'Nani',
      turning: 78,
    })!
    expect(upcomingText(u)).toBe("Nani's birthday in 5 days (turning 78)")
    const p = normaliseUpcoming({ occasion: 'pongal', label: 'Pongal', kind: 'festival', date: '2027-01-14', days_until: 22, approximate: true, user: nani })!
    expect(upcomingText(p)).toBe('Pongal in 22 days (around then)')
    expect(normaliseUpcoming({ occasion: 'pongal', user: null })).toBeNull()
  })

  it('groups festivals into one row with everyone it is for', () => {
    const papa = { id: 3, name: 'Papa', language: 'hi-IN', voice_id: null }
    const raw = [
      { occasion: 'birthday', label: 'Birthday', kind: 'personal', date: '2026-12-28', days_until: 5, user: nani, display_name: 'Nani' },
      { occasion: 'christmas', label: 'Christmas', kind: 'festival', date: '2026-12-25', days_until: 2, user: nani, display_name: 'Nani', wished: true },
      { occasion: 'christmas', label: 'Christmas', kind: 'festival', date: '2026-12-25', days_until: 2, user: papa, display_name: 'Papa' },
      { occasion: 'pongal', label: 'Pongal', kind: 'festival', date: '2027-01-14', days_until: 22, user: nani, display_name: 'Nani', wished: true },
    ]
    const rows = groupUpcoming(raw.map((r) => normaliseUpcoming(r)!))
    expect(rows.map((r) => r.text)).toEqual(["Nani's birthday in 5 days", 'Christmas in 2 days', 'Pongal in 22 days'])
    expect(rows[1].names).toEqual(['Nani', 'Papa'])
    expect(rows[1].wished).toBe(false)
    expect(rows[1].target.user.id).toBe(3) // Papa hasn't been wished yet
    expect(rows[2].wished).toBe(true)
  })

  it('says when, and checks typed dates', () => {
    expect(whenText(0)).toBe('today')
    expect(whenText(1)).toBe('tomorrow')
    expect(whenText(9)).toBe('in 9 days')
    expect(validDateValue('1948-01-05')).toBe(true)
    expect(validDateValue('02-29')).toBe(true)
    expect(validDateValue('2026-02-29')).toBe(false)
    expect(validDateValue('13-01')).toBe(false)
    expect(validDateValue('5 Jan')).toBe(false)
    expect(validDateValue('1800-01-01')).toBe(false)
    expect(occasionLabel('just_because')).toBe('Just because')
    expect(occasionLabel('some_thing')).toBe('Some thing')
  })
})

describe('endpoints', () => {
  it('drafts with the time zone, tone and trimmed note', async () => {
    route(() => json(200, wishRaw))
    const w = await wishesApi.draft({ senderId: 1, recipientId: 2, occasion: 'pongal', note: '  hi  ', style: 'formal' })
    expect(w.id).toBe(5)
    expect(calls[0].url).toBe('/api/wishes')
    const body = bodyOf(calls[0])
    expect(body).toMatchObject({ sender_id: 1, recipient_id: 2, occasion: 'pongal', note: 'hi', style: 'formal' })
    expect(typeof body.tz).toBe('number')
  })

  it('edits only the fields given, with PATCH', async () => {
    route(() => json(200, wishRaw))
    await wishesApi.edit(5, 1, { text: 'New words' })
    expect(calls[0].init?.method).toBe('PATCH')
    expect(bodyOf(calls[0])).toEqual({ user_id: 1, text: 'New words' })
    await wishesApi.edit(5, 1, { cardLine: 'Hi!', style: 'modern-colloquial', translation: 'வணக்கம்' })
    expect(bodyOf(calls[1])).toEqual({ user_id: 1, card_line: 'Hi!', style: 'modern-colloquial', translation: 'வணக்கம்' })
  })

  it('speaks, sends, reads, regenerates and deletes', async () => {
    route((url) => {
      if (url.endsWith('/speak')) return json(200, { audio_url: '/api/wishes/5/audio.wav', voice: 'cloned', cached: false })
      if (url.includes('?user_id=')) return json(200, { deleted: true })
      return json(200, { ...wishRaw, status: 'sent' })
    })
    expect(await wishesApi.speak(5, 1)).toEqual({ audioUrl: '/api/wishes/5/audio.wav', voice: 'cloned', cached: false })
    expect((await wishesApi.send(5, 1)).status).toBe('sent')
    await wishesApi.markRead(5, 2)
    await wishesApi.regenerate(5, 1, 'note')
    await wishesApi.remove(5, 1)
    expect(calls.map((c) => c.url)).toEqual([
      '/api/wishes/5/speak',
      '/api/wishes/5/send',
      '/api/wishes/5/read',
      '/api/wishes/5/regenerate',
      '/api/wishes/5?user_id=1',
    ])
    expect(bodyOf(calls[3])).toMatchObject({ user_id: 1, note: 'note' })
    expect(calls[4].init?.method).toBe('DELETE')
  })

  it('refuses audio that is not ours', async () => {
    route(() => json(200, { audio_url: 'https://elsewhere/a.wav' }))
    await expect(wishesApi.speak(5, 1)).rejects.toBeInstanceOf(ApiError)
  })

  it('maps server errors and network failures', async () => {
    route(() => json(402, { error: { code: 'out_of_credit', message: 'no credit' } }))
    await expect(wishesApi.list(1)).rejects.toMatchObject({ code: 'out_of_credit' })
    setWishesFetcher(async () => {
      throw new TypeError('offline')
    })
    await expect(wishesApi.list(1)).rejects.toMatchObject({ code: 'network' })
  })

  it('falls back to the built-in occasions when the list is empty', async () => {
    route(() => json(200, { occasions: [] }))
    expect(await wishesApi.occasions()).toBe(DEFAULT_OCCASIONS)
    route(() => json(200, { occasions: [{ id: 'pongal', label: 'Pongal', kind: 'festival', dates: ['01-14'] }] }))
    expect((await wishesApi.occasions())[0]).toMatchObject({ id: 'pongal', kind: 'festival', greeting: 'Pongal' })
  })

  it('reads upcoming and dates, and clears a date with null', async () => {
    route((url) => {
      if (url.includes('/occasions/upcoming')) return json(200, { upcoming: [{ occasion: 'new_year', date: '2027-01-01', days_until: 9, kind: 'festival', user: nani }, {}] })
      if (url.includes('/family-dates')) return json(200, { dates: [{ user: nani, display_name: 'Paati', birthday: { month: 1, day: 5, year: null } }] })
      return json(200, { birthday: null, anniversary: { month: 6, day: 10, year: 1995 } })
    })
    const up = await wishesApi.upcoming(1, 30)
    expect(up).toHaveLength(1)
    expect(calls[0].url).toMatch(/^\/api\/users\/1\/occasions\/upcoming\?tz=-?\d+&days=30$/)
    const dates = await wishesApi.familyDates(1)
    expect(dates[0]).toMatchObject({ displayName: 'Paati', birthday: { value: '01-05' }, anniversary: null })
    const saved = await wishesApi.setDates(1, 2, { birthday: '', anniversary: ' 1995-06-10 ' })
    expect(bodyOf(calls[2])).toEqual({ birthday: null, anniversary: '1995-06-10' })
    expect(calls[2].init?.method).toBe('PUT')
    expect(saved.anniversary?.value).toBe('1995-06-10')
    await wishesApi.setDates(1, 2, { birthday: '01-05' })
    expect(bodyOf(calls[3])).toEqual({ birthday: '01-05' })
  })
})
