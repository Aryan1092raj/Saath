import '../test/failOnConsole'
import { afterEach, describe, expect, it } from 'vitest'
import {
  careApi,
  lettersApi,
  normaliseCareNote,
  normaliseLetter,
  normaliseLetterBox,
  normaliseRoomCare,
  normaliseUserCare,
  percent,
  setCareFetcher,
} from './careApi'
import { ApiError } from './api'

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

const nani = { id: 2, name: 'Nani', language: 'ta-IN', voice_id: null }

const rawNote = {
  id: 5,
  room_code: 'ABC234',
  kind: 'health',
  label: 'Health',
  headline: 'Nani mentioned a health problem or pain',
  suggestion: 'Ask how they are feeling.',
  probability: 0.82,
  about: nani,
  evidence: { turn_id: 3, speaker_id: 2, text: 'My knee hurts', language: 'en-IN' },
  done: false,
  with: nani,
  call_at: '2026-12-20T10:00:00+00:00',
}

afterEach(() => setCareFetcher((...args) => fetch(...args)))

describe('care normalisers', () => {
  it('reads a care note and clamps the probability', () => {
    const n = normaliseCareNote({ ...rawNote, probability: 3 })!
    expect(n.probability).toBe(1)
    expect(n.about?.name).toBe('Nani')
    expect(n.evidence).toEqual({ text: 'My knee hurts', language: 'en-IN', speakerId: 2 })
    expect(n.withUser?.id).toBe(2)
    expect(normaliseCareNote({ id: 'x' })).toBeNull()
    expect(normaliseCareNote({ ...rawNote, evidence: { text: '  ' } })!.evidence).toBeNull()
  })

  it('reads a room check with defaults for odd fields', () => {
    const c = normaliseRoomCare({ status: 'weird', notes: [rawNote, { nope: 1 }], checked: [{ kind: 'health', probability: 0.8, flagged: true }, 4] })
    expect(c.status).toBe('none')
    expect(c.notes).toHaveLength(1)
    expect(c.checked).toEqual([{ kind: 'health', label: 'health', probability: 0.8, flagged: true }])
    expect(c.threshold).toBe(0.6)
  })

  it('reads the per-person list', () => {
    const u = normaliseUserCare({ notes: [rawNote], by_person: [{ user: nani, count: 1, kinds: ['health', 3] }, { user: null }] })
    expect(u.openCount).toBe(1)
    expect(u.byPerson).toEqual([{ user: { ...nani, language: 'ta-IN' }, count: 1, kinds: ['health'] }])
  })

  it('formats a percentage', () => {
    expect(percent(0.824)).toBe('82%')
    expect(percent(-1)).toBe('0%')
  })
})

describe('careApi', () => {
  it('asks for a room check with the user id and marks a note done', async () => {
    const seen: { url: string; body?: string }[] = []
    setCareFetcher(async (url, init) => {
      seen.push({ url: String(url), body: init?.body as string | undefined })
      if (String(url).includes('/done')) return json(200, { ...rawNote, done: true })
      return json(200, { status: 'ready', notes: [rawNote], checked: [] })
    })
    const c = await careApi.room('ABC234', 1)
    expect(seen[0].url).toBe('/api/rooms/ABC234/care?user_id=1')
    expect(c.notes[0].headline).toContain('Nani')
    const done = await careApi.setDone(5, 1, true)
    expect(done?.done).toBe(true)
    expect(seen[1]).toEqual({ url: '/api/care/5/done', body: JSON.stringify({ user_id: 1, done: true }) })
  })

  it('turns a 403 into an ApiError', async () => {
    setCareFetcher(async () => json(403, { error: { code: 'not_in_room', message: 'You are not part of this call' } }))
    await expect(careApi.room('ABC234', 9)).rejects.toBeInstanceOf(ApiError)
  })

  it('reports a network failure', async () => {
    setCareFetcher(async () => {
      throw new TypeError('offline')
    })
    await expect(careApi.forUser(1)).rejects.toMatchObject({ code: 'network' })
  })
})

const rawLetter = {
  id: 9,
  sender_id: 1,
  recipient_id: 2,
  sender: { id: 1, name: 'Aryan', language: 'en-IN', voice_id: null },
  recipient: nani,
  source_language: 'en-IN',
  target_language: 'ta-IN',
  text: 'Dear Nani.',
  translation: 'அன்புள்ள பாட்டி.',
  preview: 'அன்புள்ள பாட்டி.',
  degraded: false,
  duration_s: 42.5,
  voice: null,
  audio_url: null,
  created_at: '2026-12-21T09:00:00+00:00',
  unread: true,
}

describe('letters', () => {
  it('normalises letters and refuses foreign audio urls', () => {
    const l = normaliseLetter({ ...rawLetter, audio_url: 'https://evil.example/x.wav' })!
    expect(l.audioUrl).toBeNull()
    expect(l.durationS).toBe(42.5)
    expect(normaliseLetter({ id: 1 })).toBeNull()
    const box = normaliseLetterBox({ inbox: [rawLetter, null], sent: 'x' })
    expect(box.inbox).toHaveLength(1)
    expect(box.sent).toEqual([])
    expect(box.unread).toBe(1)
  })

  it('sends every part as audio in one form', async () => {
    let form: FormData | null = null
    setCareFetcher(async (url, init) => {
      expect(String(url)).toBe('/api/letters')
      form = init?.body as FormData
      return json(200, rawLetter)
    })
    const parts = [new Blob(['a'], { type: 'audio/wav' }), new Blob(['b'], { type: 'audio/wav' })]
    const l = await lettersApi.send(1, 2, parts)
    expect(l.id).toBe(9)
    expect(form!.get('sender_id')).toBe('1')
    expect(form!.get('recipient_id')).toBe('2')
    expect(form!.getAll('audio')).toHaveLength(2)
  })

  it('speaks a letter and only accepts our own audio path', async () => {
    setCareFetcher(async () => json(200, { audio_url: '/api/letters/9/audio.wav', voice: 'cloned' }))
    expect(await lettersApi.speak(9, 2)).toEqual({ audioUrl: '/api/letters/9/audio.wav', voice: 'cloned' })
    setCareFetcher(async () => json(200, { audio_url: 'javascript:alert(1)' }))
    await expect(lettersApi.speak(9, 2)).rejects.toBeInstanceOf(ApiError)
  })
})
