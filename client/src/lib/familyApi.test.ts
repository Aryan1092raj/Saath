import '../test/failOnConsole'
import { afterEach, describe, expect, it } from 'vitest'
import { ApiError } from './api'
import {
  agoText,
  daysSinceIso,
  familyApi,
  normaliseMember,
  normaliseNote,
  normaliseNotesBox,
  normaliseStreak,
  setFamilyFetcher,
  tzMinutes,
} from './familyApi'

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

const nani = { id: 2, name: 'Kamala', language: 'ta-IN', voice_id: null }

const serverNote = {
  id: 5,
  sender_id: 2,
  recipient_id: 1,
  sender: nani,
  recipient: { id: 1, name: 'Asha', language: 'en-IN', voice_id: 'v1' },
  reply_to_id: null,
  source_language: 'ta-IN',
  target_language: 'en-IN',
  transcript: 'சாப்பிட்டியா?',
  translation: 'Did you eat?',
  voice: 'cloned',
  audio_url: '/api/note-audio/5.wav',
  duration_s: 3.2,
  created_at: '2026-12-22T10:00:00+00:00',
  read_at: null,
  unread: true,
}

afterEach(() => setFamilyFetcher((...args) => fetch(...args)))

describe('familyApi normalisers', () => {
  it('reads a family member and fills gaps', () => {
    const m = normaliseMember({
      user: nani,
      nickname: 'Nani',
      display_name: 'Nani',
      last_call_at: '2026-12-20T10:00:00+00:00',
      days_since_last_call: 3,
      call_count: 2,
      last_room_code: 'ABC234',
      starters: ['How is the knee?', 7],
      unread_notes: 1,
    })
    expect(m).toEqual({
      user: nani,
      nickname: 'Nani',
      displayName: 'Nani',
      lastCallAt: '2026-12-20T10:00:00+00:00',
      daysSince: 3,
      callCount: 2,
      lastRoomCode: 'ABC234',
      starters: ['How is the knee?'],
      unreadNotes: 1,
    })
    const bare = normaliseMember({ user: { id: 3, name: 'Raj', language: 'xx' } })
    expect(bare?.displayName).toBe('Raj')
    expect(bare?.user.language).toBe('en-IN')
    expect(bare?.daysSince).toBeNull()
    expect(normaliseMember({ user: { name: 'no id' } })).toBeNull()
    expect(normaliseMember(null)).toBeNull()
  })

  it('reads a streak with nudges', () => {
    const s = normaliseStreak({
      current_weeks: 3,
      best_weeks: 5,
      called_this_week: false,
      at_risk: true,
      total_calls: 9,
      history: [{ week_start: '2026-12-21', called: true }, { nope: 1 }],
      nudges: [
        { user: nani, display_name: 'Nani', days_since_last_call: 9, starters: ['a', 'b', 'c'] },
        { user: null },
      ],
    })
    expect(s.currentWeeks).toBe(3)
    expect(s.atRisk).toBe(true)
    expect(s.history).toEqual([{ weekStart: '2026-12-21', called: true }])
    expect(s.nudges).toEqual([{ user: nani, displayName: 'Nani', daysSince: 9, starters: ['a', 'b'] }])
    expect(normaliseStreak('junk')).toMatchObject({ currentWeeks: 0, nudges: [], history: [] })
  })

  it('reads notes and counts unread when the server leaves it out', () => {
    const n = normaliseNote(serverNote)!
    expect(n).toMatchObject({
      id: 5,
      senderId: 2,
      translation: 'Did you eat?',
      audioUrl: '/api/note-audio/5.wav',
      durationS: 3.2,
      unread: true,
    })
    expect(n.sender?.name).toBe('Kamala')
    expect(normaliseNote({ id: 'x' })).toBeNull()
    const box = normaliseNotesBox({ inbox: [serverNote, { ...serverNote, id: 6, unread: false }, 'junk'], sent: null })
    expect(box.inbox.map((x) => x.id)).toEqual([5, 6])
    expect(box.sent).toEqual([])
    expect(box.unread).toBe(1)
  })
})

describe('familyApi endpoints', () => {
  it('calls the family, streak and notes endpoints', async () => {
    const urls: string[] = []
    setFamilyFetcher(async (url) => {
      const u = String(url)
      urls.push(u)
      if (u.includes('/family')) return json(200, { family: [{ user: nani, call_count: 1 }] })
      if (u.includes('/streak')) return json(200, { current_weeks: 2, nudges: [] })
      return json(200, { inbox: [serverNote], sent: [], unread: 1 })
    })
    const fam = await familyApi.family(1)
    expect(fam).toHaveLength(1)
    expect(fam[0].callCount).toBe(1)
    expect((await familyApi.streak(1)).currentWeeks).toBe(2)
    expect((await familyApi.notes(1)).unread).toBe(1)
    const tz = tzMinutes()
    expect(urls).toEqual([`/api/users/1/family?tz=${tz}`, `/api/users/1/streak?tz=${tz}`, '/api/users/1/notes'])
  })

  it('saves a nickname, and sends an empty one as null', async () => {
    const bodies: unknown[] = []
    setFamilyFetcher(async (url, init) => {
      expect(String(url)).toBe('/api/users/1/family/2')
      expect(init?.method).toBe('PUT')
      const body = JSON.parse(String(init?.body))
      bodies.push(body)
      return json(200, { user: nani, nickname: body.nickname, display_name: body.nickname ?? 'Kamala' })
    })
    expect(await familyApi.setNickname(1, 2, '  Nani ')).toEqual({ nickname: 'Nani', displayName: 'Nani' })
    expect(await familyApi.setNickname(1, 2, '   ')).toEqual({ nickname: null, displayName: 'Kamala' })
    expect(bodies).toEqual([{ nickname: 'Nani' }, { nickname: null }])
  })

  it('sends a voice note as multipart and marks it read', async () => {
    let form: FormData | null = null
    setFamilyFetcher(async (url, init) => {
      if (String(url) === '/api/notes') {
        form = init?.body as FormData
        return json(200, serverNote)
      }
      expect(String(url)).toBe('/api/notes/5/read')
      expect(JSON.parse(String(init?.body))).toEqual({ user_id: 1 })
      return json(200, { ...serverNote, unread: false, read_at: '2026-12-23T00:00:00+00:00' })
    })
    const note = await familyApi.sendNote(2, 1, new Blob(['RIFF'], { type: 'audio/wav' }), 4)
    expect(note.id).toBe(5)
    const f = form as unknown as FormData
    expect(f.get('sender_id')).toBe('2')
    expect(f.get('recipient_id')).toBe('1')
    expect(f.get('reply_to_id')).toBe('4')
    expect(f.get('audio')).toBeInstanceOf(Blob)
    expect((await familyApi.markRead(5, 1))?.unread).toBe(false)
  })

  it('maps server errors to ApiError codes', async () => {
    setFamilyFetcher(async () => json(402, { error: { code: 'out_of_credit', message: 'no credit' } }))
    await expect(familyApi.sendNote(1, 2, new Blob())).rejects.toMatchObject({ code: 'out_of_credit' })
    setFamilyFetcher(async () => {
      throw new TypeError('offline')
    })
    const err = await familyApi.family(1).catch((e) => e)
    expect(err).toBeInstanceOf(ApiError)
    expect(err.code).toBe('network')
  })
})

describe('time helpers', () => {
  it('words a day count', () => {
    expect(agoText(0)).toBe('today')
    expect(agoText(1)).toBe('yesterday')
    expect(agoText(3)).toBe('3 days ago')
    expect(agoText(21)).toBe('3 weeks ago')
    expect(agoText(90)).toBe('3 months ago')
    expect(agoText(null)).toBe('')
  })

  it('counts calendar days', () => {
    const now = new Date(2026, 11, 23, 9, 0)
    expect(daysSinceIso(new Date(2026, 11, 20, 23, 0).toISOString(), now)).toBe(3)
    expect(daysSinceIso(new Date(2026, 11, 23, 1, 0).toISOString(), now)).toBe(0)
    expect(daysSinceIso('not a date', now)).toBeNull()
    expect(daysSinceIso(null, now)).toBeNull()
  })
})
