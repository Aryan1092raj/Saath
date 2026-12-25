// @vitest-environment jsdom
import '../test/failOnConsole'
import { afterEach, describe, expect, it } from 'vitest'
import {
  ShareError,
  checkShareFile,
  lastCall,
  loadRomanPref,
  needsConversion,
  parseShare,
  rememberCall,
  saveRomanPref,
  setShareFetcher,
  shareApi,
} from './shareApi'
import { parseRoomEvent } from './ws'

const respond = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

type Call = { url: string; init?: RequestInit }
function record(reply: (url: string) => Response) {
  const calls: Call[] = []
  setShareFetcher(async (url, init) => {
    calls.push({ url: String(url), init })
    return reply(String(url))
  })
  return calls
}

const SHARE = {
  id: 4,
  room_code: 'ABC123',
  sharer_id: 2,
  listener_id: 1,
  kind: 'image',
  source_language: 'ta-IN',
  target_language: 'en-IN',
  original_text: 'அரிசி 2 கப்',
  translation: 'Rice, 2 cups',
  truncated: false,
  image_url: '/api/shares/4/image',
  audio_url: null,
  created_at: '2026-12-23T10:00:00+00:00',
}

afterEach(() => {
  setShareFetcher((...args) => fetch(...args))
  sessionStorage.clear()
  localStorage.clear()
})

describe('shareApi requests', () => {
  it('uploads a photo as multipart with the user id', async () => {
    const calls = record(() => respond(200, SHARE))
    const blob = new Blob([new Uint8Array([0xff, 0xd8, 0xff])], { type: 'image/jpeg' })
    const share = await shareApi.share('ABC123', 1, blob, 'ta-IN')
    expect(share.translation).toBe('Rice, 2 cups')
    expect(calls[0].url).toBe('/api/rooms/ABC123/shares')
    expect(calls[0].init?.method).toBe('POST')
    const form = calls[0].init?.body as FormData
    expect(form.get('user_id')).toBe('1')
    expect(form.get('language')).toBe('ta-IN')
    expect((form.get('file') as File).name).toBe('share.jpg')
  })

  it('names PDFs and PNGs by type', async () => {
    const calls = record(() => respond(200, SHARE))
    await shareApi.share('ABC123', 1, new Blob(['%PDF-'], { type: 'application/pdf' }))
    await shareApi.share('ABC123', 1, new Blob(['x'], { type: 'image/png' }))
    expect(((calls[0].init?.body as FormData).get('file') as File).name).toBe('share.pdf')
    expect(((calls[1].init?.body as FormData).get('file') as File).name).toBe('share.png')
    expect((calls[0].init?.body as FormData).has('language')).toBe(false)
  })

  it('lists shares, reads aloud, fetches the recap and captions', async () => {
    const calls = record((url) => {
      if (url.endsWith('/shares')) return respond(200, { shares: [SHARE] })
      if (url.endsWith('/speak')) return respond(200, { audio_url: '/api/shares/4/audio.wav' })
      if (url.endsWith('/recap'))
        return respond(200, { text: 'நீங்கள் பேசினீர்கள்', language: 'ta-IN', audio_url: '/api/rooms/ABC123/recap/1.wav', cached: false })
      return respond(200, { captions: { '9': { transcript: 'saappittiyaa?', translation: null } } })
    })
    expect((await shareApi.list('ABC123'))[0].id).toBe(4)
    expect((await shareApi.speak(4, 1)).audio_url).toBe('/api/shares/4/audio.wav')
    expect((await shareApi.recap('ABC123', 1)).language).toBe('ta-IN')
    expect(await shareApi.roman('ABC123', 1, ['9', 10])).toEqual({ '9': { transcript: 'saappittiyaa?', translation: null } })

    expect(calls.map((c) => c.url)).toEqual([
      '/api/rooms/ABC123/shares',
      '/api/shares/4/speak',
      '/api/rooms/ABC123/recap',
      '/api/rooms/ABC123/roman',
    ])
    expect(JSON.parse(String(calls[1].init?.body))).toEqual({ user_id: 1 })
    expect(JSON.parse(String(calls[3].init?.body))).toEqual({ user_id: 1, turn_ids: [9, 10] })
  })

  it('caps caption requests at 50 turns', async () => {
    const calls = record(() => respond(200, { captions: {} }))
    await shareApi.roman('ABC123', 1, Array.from({ length: 80 }, (_, i) => i + 1))
    expect(JSON.parse(String(calls[0].init?.body)).turn_ids).toHaveLength(50)
  })
})

describe('share errors', () => {
  it('uses friendly text for share codes and keeps the server reason for bad files', async () => {
    record(() => respond(400, { error: { code: 'bad_file', message: 'This PDF has more than one page.' } }))
    await expect(shareApi.share('ABC123', 1, new Blob(['x']))).rejects.toMatchObject({
      code: 'bad_file',
      message: 'This PDF has more than one page.',
    })
    record(() => respond(413, { error: { code: 'file_too_large', message: 'big' } }))
    await expect(shareApi.share('ABC123', 1, new Blob(['x']))).rejects.toThrow(/5 MB/)
    record(() => respond(422, { error: { code: 'no_text', message: 'x' } }))
    await expect(shareApi.share('ABC123', 1, new Blob(['x']))).rejects.toThrow(/No writing/)
  })

  it('falls back to the general messages for Sarvam errors', async () => {
    record(() => respond(402, { error: { code: 'out_of_credit', message: 'none' } }))
    const err = await shareApi.recap('ABC123', 1).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(ShareError)
    expect((err as ShareError).message).toMatch(/credit/i)
  })

  it('reports a network failure', async () => {
    setShareFetcher(async () => {
      throw new TypeError('offline')
    })
    await expect(shareApi.list('ABC123')).rejects.toMatchObject({ code: 'network' })
  })
})

describe('file checks', () => {
  it('accepts photos and PDFs only', () => {
    expect(checkShareFile({ type: 'image/jpeg', size: 1000 })).toBeNull()
    expect(checkShareFile({ type: 'image/webp', size: 1000 })).toBeNull()
    expect(checkShareFile({ type: 'image/png', size: 9_000_000 })).toBeNull() // shrunk before upload
    expect(checkShareFile({ type: 'application/pdf', size: 1000 })).toBeNull()
    expect(checkShareFile({ type: 'application/pdf', size: 6_000_000 })).toMatch(/5 MB/)
    expect(checkShareFile({ type: 'image/gif', size: 1000 })).toMatch(/JPG or PNG/)
    expect(checkShareFile({ type: 'image/jpeg', size: 0 })).toMatch(/empty/)
  })

  it('converts WEBP and oversized photos only', () => {
    expect(needsConversion({ type: 'image/webp', size: 10 })).toBe(true)
    expect(needsConversion({ type: 'image/jpeg', size: 6_000_000 })).toBe(true)
    expect(needsConversion({ type: 'image/jpeg', size: 10 })).toBe(false)
    expect(needsConversion({ type: 'application/pdf', size: 6_000_000 })).toBe(false)
  })
})

describe('parseShare and the share events', () => {
  it('keeps only our own media paths', () => {
    expect(parseShare(SHARE)?.image_url).toBe('/api/shares/4/image')
    expect(parseShare({ ...SHARE, image_url: 'https://evil.example/x.png' })?.image_url).toBeNull()
    expect(parseShare({ ...SHARE, audio_url: 'javascript:alert(1)' })?.audio_url).toBeNull()
    expect(parseShare({ id: 1 })).toBeNull()
    expect(parseShare(null)).toBeNull()
  })

  it('parses share, share_processing and share errors from the socket', () => {
    const e = parseRoomEvent(JSON.stringify({ type: 'share', share: SHARE }))
    expect(e?.type).toBe('share')
    expect(e?.type === 'share' && e.share.translation).toBe('Rice, 2 cups')
    expect(parseRoomEvent(JSON.stringify({ type: 'share', share: { nope: 1 } }))).toBeNull()

    const p = parseRoomEvent(JSON.stringify({ type: 'share_processing', user_id: 2, share_id: 4 }))
    expect(p).toMatchObject({ type: 'share_processing', userId: 2 })

    const err = parseRoomEvent(
      JSON.stringify({ type: 'error', kind: 'share', user_id: 2, error: { code: 'no_text', message: 'No writing' } }),
    )
    expect(err).toMatchObject({ type: 'share_error', userId: 2, message: 'No writing' })
    // Turn errors are still ignored, as before.
    expect(parseRoomEvent(JSON.stringify({ type: 'error', error: { code: 'x' } }))).toBeNull()
  })
})

describe('stored bits', () => {
  it('remembers the last call for the recap', () => {
    expect(lastCall()).toBeNull()
    rememberCall('ABC123', 7)
    expect(lastCall()).toEqual({ code: 'ABC123', userId: 7 })
    sessionStorage.setItem('saath.lastCall', JSON.stringify({ code: '../x', userId: 1 }))
    expect(lastCall()).toBeNull()
    sessionStorage.setItem('saath.lastCall', '{bad json')
    expect(lastCall()).toBeNull()
  })

  it('remembers the caption toggle', () => {
    expect(loadRomanPref()).toBe(false)
    saveRomanPref(true)
    expect(loadRomanPref()).toBe(true)
    saveRomanPref(false)
    expect(loadRomanPref()).toBe(false)
  })
})
