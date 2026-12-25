import '../test/failOnConsole'
import { afterEach, describe, expect, it } from 'vitest'
import {
  ApiError,
  api,
  audioUrl,
  cleanRoomCode,
  friendlyMessage,
  normalisePastCall,
  normaliseRoom,
  normaliseStarters,
  parseError,
  setFetcher,
} from './api'

const respond = (status: number, body: unknown) =>
  new Response(body === undefined ? '' : JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })

afterEach(() => setFetcher((...args) => fetch(...args)))

it('sends a clip to the voice check as a WAV upload', async () => {
  let sent: { url: string; init?: RequestInit } | undefined
  setFetcher(async (url, init) => {
    sent = { url: String(url), init }
    return respond(200, { verdict: 'watermarked', analysed_seconds: 8 })
  })
  const clip = new File(['RIFF'], 'nani.wav', { type: 'audio/wav' })
  expect((await api.checkVoice(clip)).verdict).toBe('watermarked')
  expect(sent?.url).toBe('/api/voice-check')
  expect(sent?.init?.method).toBe('POST')
  expect(((sent?.init?.body as FormData).get('clip') as File).name).toBe('nani.wav')
})

describe('parseError', () => {
  it('reads the contract error shape', () => {
    const e = parseError(402, { error: { code: 'out_of_credit', message: 'no credit' } })
    expect(e.code).toBe('out_of_credit')
    expect(e.friendly).toMatch(/credit/i)
  })

  it('falls back to status when the code is missing', () => {
    expect(parseError(429, {}).code).toBe('rate_limited')
    expect(parseError(402, null).code).toBe('out_of_credit')
    expect(parseError(502, { detail: 'boom' }).code).toBe('upstream_error')
    expect(parseError(404, null).code).toBe('not_found')
  })

  it('uses an unknown server code with its message, not a guess from the status', () => {
    const e = parseError(413, { error: { code: 'file_too_large', message: 'The file is larger than 5 MB' } })
    expect(e.code).toBe('unknown')
    expect(e.friendly).toBe('The file is larger than 5 MB')
    expect(e.friendly).not.toMatch(/30 seconds/)
    const conflict = parseError(409, { error: { code: 'already_sent', message: 'This wish has already been sent' } })
    expect(conflict.friendly).toBe('This wish has already been sent')
    expect(parseError(500, { error: { code: 'mystery' } }).friendly).toBe('Something went wrong. Please try again.')
    expect(parseError(413, {}).code).toBe('audio_too_long') // no code at all: the status still helps
  })

  it('accepts a FastAPI style detail object', () => {
    const e = parseError(400, { detail: { code: 'no_consent', message: 'tick it' } })
    expect(e.code).toBe('no_consent')
  })

  it('has friendly text for every contract code', () => {
    for (const code of ['out_of_credit', 'rate_limited', 'no_audio', 'audio_too_long', 'no_consent', 'upstream_error']) {
      const text = friendlyMessage(code)
      expect(text.length).toBeGreaterThan(10)
      expect(text).not.toContain('_')
    }
  })

  it('uses the server message for unknown codes', () => {
    expect(friendlyMessage('weird', 'Room is full')).toBe('Room is full')
  })
})

describe('request', () => {
  it('maps a fetch failure to a network error', async () => {
    setFetcher(async () => {
      throw new TypeError('Failed to fetch')
    })
    await expect(api.health()).rejects.toMatchObject({ code: 'network' })
  })

  it('posts JSON to create a user', async () => {
    let seen: { url: string; init?: RequestInit } | null = null
    setFetcher(async (url, init) => {
      seen = { url: String(url), init }
      return respond(200, { id: 7, name: 'Asha', language: 'ta-IN', voice_id: null })
    })
    const user = await api.createUser('Asha', 'ta-IN')
    expect(user.id).toBe(7)
    expect(seen!.url).toBe('/api/users')
    expect(seen!.init?.method).toBe('POST')
    expect(JSON.parse(String(seen!.init?.body))).toEqual({ name: 'Asha', language: 'ta-IN' })
  })

  it('sends turn audio as multipart with user_id and audio', async () => {
    let form: FormData | null = null
    setFetcher(async (_url, init) => {
      form = init?.body as FormData
      return respond(200, { id: 1 })
    })
    await api.sendTurn('ABC123', 3, new Blob([new Uint8Array(10)], { type: 'audio/wav' }), 'recording-1')
    expect(form!.get('client_key')).toBe('recording-1')
    expect(form!.get('user_id')).toBe('3')
    expect(form!.get('audio')).toBeInstanceOf(Blob)
  })

  it('sends consent with the voice reference', async () => {
    let form: FormData | null = null
    setFetcher(async (_url, init) => {
      form = init?.body as FormData
      return respond(200, { voice_id: 'v1' })
    })
    await api.uploadVoice(3, new Blob([new Uint8Array(10)]), true)
    expect(form!.get('consent')).toBe('true')
    expect(form!.get('reference')).toBeInstanceOf(Blob)
  })

  it('throws ApiError with the server code', async () => {
    setFetcher(async () => respond(400, { error: { code: 'no_audio', message: 'empty' } }))
    const err = await api.sendTurn('ABC123', 1, new Blob([]), 'recording-1').catch((e) => e)
    expect(err).toBeInstanceOf(ApiError)
    expect(err.code).toBe('no_audio')
  })
})

describe('normalisers', () => {
  it('normalises room state with participants or users', () => {
    expect(normaliseRoom({ participants: [{ id: 1 }] }, 'XYZ').users).toHaveLength(1)
    expect(normaliseRoom({ users: [], online: [1, '2', null] }, 'X').online).toEqual([1, '2'])
    expect('online' in normaliseRoom({ users: [] }, 'X')).toBe(false)
    const r = normaliseRoom({ code: 'ABCDEF', users: [], turns: [{ id: 1 }], status: 'ended' }, 'X')
    expect(r).toMatchObject({ code: 'ABCDEF', ended: true })
    expect(r.turns).toHaveLength(1)
  })

  it('normalises next-call starters from several shapes', () => {
    expect(normaliseStarters(['a', 'b'])).toEqual(['a', 'b'])
    expect(normaliseStarters({ starters: ['c'] })).toEqual(['c'])
    expect(normaliseStarters({ follow_ups: ['d', 3] })).toEqual(['d'])
    expect(normaliseStarters(null)).toEqual([])
  })

  it('normalises past calls', () => {
    const c = normalisePastCall({ code: 'A', summary: 's', with: { name: 'Nani', language: 'ta-IN' }, ended_at: 't' })
    expect(c).toMatchObject({ with_name: 'Nani', with_language: 'ta-IN', when: 't', follow_ups: [] })
  })
})

describe('helpers', () => {
  it('cleans room codes', () => {
    expect(cleanRoomCode(' ab-c 12d9 ')).toBe('ABC12D')
  })
  it('builds audio urls', () => {
    expect(audioUrl('/api/audio/1.wav')).toBe('/api/audio/1.wav')
    expect(audioUrl('api/audio/1.wav')).toBe('/api/audio/1.wav')
    expect(audioUrl(null)).toBeNull()
  })
})
