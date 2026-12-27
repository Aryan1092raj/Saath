// @vitest-environment jsdom
import '../test/failOnConsole'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Recorder, type Recording } from '../audio/recorder'
import { setFetcher, type User } from '../lib/api'
import { setShareFetcher } from '../lib/shareApi'
import { CallRoom } from './CallRoom'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

class FakeSocket {
  static instances: FakeSocket[] = []
  onopen: (() => void) | null = null
  onmessage: ((e: { data: string }) => void) | null = null
  onclose: (() => void) | null = null
  onerror: (() => void) | null = null
  constructor(readonly url: string) {
    FakeSocket.instances.push(this)
  }
  close() {}
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

const ME: User = { id: 1, name: 'Aryan', language: 'en-IN', voice_id: null }
const NANI: User = { id: 2, name: 'Nani', language: 'ta-IN', voice_id: null }
const PAPA: User = { id: 3, name: 'Papa', language: 'hi-IN', voice_id: null }
const DIDI: User = { id: 4, name: 'Didi', language: 'bn-IN', voice_id: null }

const member = (user: User, role = 'member', active = true) => ({ user, role, active, joined_at: '2026-12-23T10:00:00+00:00' })

const groupRoom = (extra: Record<string, unknown> = {}) => ({
  code: 'FAM234',
  status: 'active',
  host: ME,
  guest: NANI,
  users: [ME, NANI, PAPA],
  members: [member(ME, 'host'), member(NANI), member(PAPA)],
  max_members: 4,
  seats_left: 1,
  turns: [],
  ended: false,
  online: [1, 2, 3],
  ...extra,
})

/** A turn from Papa (Hindi), as the server sends it to me: my own language and audio. */
const PAPA_TURN = {
  id: 21,
  speaker_id: 3,
  listener_id: 1,
  listener_ids: [1, 2],
  source_language: 'hi-IN',
  target_language: 'en-IN',
  transcript: 'खाना खाया?',
  translation: 'Did you eat?',
  audio_url: '/api/audio/21/en-IN.wav',
  voice: 'bulbul',
  renditions: [
    { language: 'en-IN', listener_ids: [1], voice: 'bulbul' },
    { language: 'ta-IN', listener_ids: [2], voice: 'bulbul' },
  ],
  rendition_missing: false,
  timings_ms: { stt: 300, translate: 200, tts: 900 },
  created_at: '2026-12-23T10:01:00+00:00',
}

let container: HTMLDivElement
let root: Root
let play: ReturnType<typeof vi.fn>
let played: string[]

const flush = () => act(async () => new Promise((r) => setTimeout(r, 0)))
const button = (text: string) =>
  Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes(text)) as HTMLButtonElement | undefined
const push = (msg: unknown) =>
  act(async () => {
    FakeSocket.instances.at(-1)!.onmessage?.({ data: JSON.stringify(msg) })
  })

beforeEach(() => {
  window.matchMedia = vi.fn().mockReturnValue({ matches: false }) as unknown as typeof window.matchMedia
  vi.stubGlobal('WebSocket', FakeSocket)
  FakeSocket.instances = []
  played = []
  play = vi.fn(function (this: HTMLMediaElement) {
    played.push(this.getAttribute('src') ?? this.src)
    return Promise.resolve()
  })
  HTMLMediaElement.prototype.play = play as unknown as HTMLMediaElement['play']
  HTMLMediaElement.prototype.pause = vi.fn()
  URL.createObjectURL = vi.fn().mockReturnValue('blob:x')
  URL.revokeObjectURL = vi.fn()
  setFetcher(async () => json(200, groupRoom()))
  setShareFetcher(async () => json(200, { shares: [] }))
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
  setFetcher((...a) => fetch(...a))
  setShareFetcher((...a) => fetch(...a))
})

async function renderCall(onLeave = () => {}) {
  await act(async () => {
    root.render(<CallRoom user={ME} code="FAM234" starters={[]} onEnded={() => {}} onLeave={onLeave} />)
  })
  await flush()
}

async function joinAudio() {
  await act(async () => button('Join with audio')!.click())
  await flush()
}

describe('a three-person call', () => {
  it('shows everyone with their colour, language and presence', async () => {
    await renderCall()
    expect(container.querySelector('.call-title strong')?.textContent).toBe('You, Nani & Papa')
    const title = container.querySelector('.call-title')?.textContent ?? ''
    expect(title).toContain('தமிழ்')
    expect(title).toContain('हिन्दी')

    const people = Array.from(container.querySelectorAll('.people-strip .person:not(.person-add)'))
    expect(people.map((p) => p.querySelector('.person-name')?.textContent)).toEqual(['You', 'Nani', 'Papa'])
    expect(people.map((p) => p.getAttribute('data-tone'))).toEqual(['you', 'them', 'm3'])
    expect(people[2].querySelector('.person-lang')?.textContent).toBe('हिन्दी')
    expect(people.every((p) => p.querySelector('.presence.on'))).toBe(true)
    expect(container.querySelector('.person-add')?.textContent).toContain('1 seat left')
    expect(container.textContent).not.toContain('undefined')
  })

  it('opens the invite card from the strip', async () => {
    await renderCall()
    await joinAudio()
    expect(container.querySelector('.invite-panel')).toBeNull()
    await act(async () => (container.querySelector('.person-invite') as HTMLButtonElement).click())
    const panel = container.querySelector('.invite-panel')
    expect(panel?.textContent).toContain('Invite up to 1 more family member')
    expect(panel?.textContent).toContain('FAM234')
  })

  it('invites up to three family members while waiting alone', async () => {
    setFetcher(async () =>
      json(200, groupRoom({ users: [ME], members: [member(ME, 'host')], seats_left: 3, status: 'waiting', online: [1] })),
    )
    await renderCall()
    expect(container.querySelector('.call-title strong')?.textContent).toBe('Waiting for family')
    expect(container.querySelector('.feed-empty')?.textContent).toContain('Invite up to 3 family members')
    const otherPhone = container.querySelector<HTMLAnchorElement>('a[href*="as=second"]')
    expect(otherPhone?.textContent).toContain('Open the other phone')
    expect(new URL(otherPhone!.href).searchParams.get('as')).toBe('second')
    expect(otherPhone?.target).toBe('_blank')
  })

  it('plays only my own rendition and names each speaker', async () => {
    await renderCall()
    await joinAudio()
    play.mockClear()
    played = []
    await push({ type: 'turn', turn: PAPA_TURN })
    await flush()
    const bubble = container.querySelector('.bubble:not(.pending)')!
    expect(bubble.querySelector('.who')?.textContent).toBe('Papa')
    expect(bubble.getAttribute('data-tone')).toBe('m3')
    expect(bubble.querySelector('.translation')?.textContent).toBe('Did you eat?')
    expect(bubble.querySelector('.original')?.textContent).toBe('खाना खाया?')
    expect(played.some((src) => src.includes('/api/audio/21/en-IN.wav'))).toBe(true)

    // A turn whose recipient is someone else is shown but never played here.
    played = []
    await push({ type: 'turn', turn: { ...PAPA_TURN, id: 22, listener_id: 2, audio_url: '/api/audio/22.wav' } })
    await flush()
    expect(played).toEqual([])
  })

  describe('while the live connection is down', () => {
    let gets: number
    let answer: () => Promise<Response>
    const onEnded = vi.fn()
    const tick = async () => {
      await act(async () => void vi.advanceTimersByTime(3000))
      await flush()
    }

    beforeEach(async () => {
      vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
      gets = 0
      onEnded.mockClear()
      setFetcher(async (url, init) => {
        if (init?.method === 'POST' || !String(url).endsWith('/rooms/FAM234')) return json(200, groupRoom())
        gets++
        return answer()
      })
      await act(async () => {
        root.render(<CallRoom user={ME} code="FAM234" starters={[]} onEnded={onEnded} onLeave={() => {}} />)
      })
      await flush()
      await joinAudio()
      played = []
    })
    afterEach(() => vi.useRealTimers())

    it('asks for new turns, and shows and plays each one once', async () => {
      // Caught halfway through being saved: left for the next time.
      answer = async () => json(200, groupRoom({ turns: [{ ...PAPA_TURN, renditions: [], audio_url: null }] }))
      await tick()
      expect(container.querySelectorAll('.bubble')).toHaveLength(0)
      answer = async () => json(200, groupRoom({ turns: [PAPA_TURN] }))
      await tick()
      await tick()
      expect(gets).toBe(3)
      expect(container.querySelectorAll('.bubble')).toHaveLength(1)
      expect(played.filter((src) => src.includes('/api/audio/21/'))).toHaveLength(1)
    })

    it('asks again after a request that hung, and shows older missed turns without playing them', async () => {
      const now = vi.spyOn(Date, 'now')
      const start = Date.now()
      answer = () => new Promise(() => {})
      await tick()
      now.mockReturnValue(start + 60_000)
      answer = async () => json(200, groupRoom({ turns: [PAPA_TURN] }))
      await tick()
      now.mockRestore()
      expect(gets).toBe(2)
      expect(container.querySelectorAll('.bubble')).toHaveLength(1)
      expect(played).toEqual([])
    })

    it('asks one at a time, and drops an answer that comes after the connection is back', async () => {
      let resolve!: (r: Response) => void
      answer = () => new Promise((r) => (resolve = r))
      await tick()
      await tick()
      expect(gets).toBe(1)
      await act(async () => FakeSocket.instances.at(-1)!.onopen?.())
      await act(async () => resolve(json(200, groupRoom({ turns: [PAPA_TURN], ended: true }))))
      await flush()
      expect(container.querySelectorAll('.bubble')).toHaveLength(0)
      expect(onEnded).not.toHaveBeenCalled()
      await tick()
      expect(gets).toBe(1)
      // What was said in between comes with the connection's first message.
      await push({ type: 'joined', user_id: 1, room: groupRoom({ turns: [PAPA_TURN] }) })
      expect(container.querySelectorAll('.bubble')).toHaveLength(1)
    })

    it('ends when someone else ended the call', async () => {
      answer = async () => json(200, groupRoom({ ended: true, status: 'ended' }))
      await tick()
      await tick()
      expect(onEnded).toHaveBeenCalledTimes(1)
      expect(gets).toBe(1)
    })
  })

  it('says to type when the microphone is off', async () => {
    await renderCall()
    expect(container.querySelector('.feed-empty')?.textContent).toContain('Tap the button and speak')
    await joinAudio() // jsdom has no microphone
    expect(container.querySelector('.feed-empty')?.textContent).toContain('Type below. They will hear it in their own language.')
    expect(container.querySelector('.feed-empty')?.textContent).not.toContain('Tap the button')
  })

  it('asks for my language by itself when I joined while a line was being translated', async () => {
    await renderCall()
    await joinAudio()
    played = []
    setFetcher(async () => json(200, { ...PAPA_TURN, id: 25, translation: 'I will come on Sunday', audio_url: '/api/audio/25/en-IN.wav' }))
    await push({ type: 'turn', turn: { ...PAPA_TURN, id: 25, rendition_missing: true, audio_url: null, translation: '[ta-IN] x' } })
    await flush()
    expect(container.textContent).toContain('I will come on Sunday')
    expect(played.join()).toContain('/api/audio/25/en-IN.wav')
  })

  it('translates an earlier message on request', async () => {
    await renderCall()
    await joinAudio()
    played = []
    setFetcher(async () => json(502, {})) // the automatic try fails
    await push({ type: 'turn', turn: { ...PAPA_TURN, id: 23, rendition_missing: true, audio_url: null, translation: '[ta-IN] x' } })
    let url = ''
    setFetcher(async (u) => {
      url = String(u)
      return json(200, { ...PAPA_TURN, id: 23, translation: 'I will come on Sunday', audio_url: '/api/audio/23/en-IN.wav' })
    })
    await act(async () => button('Translate for me')!.click())
    await flush()
    expect(url).toContain('/rooms/FAM234/turns/23/translate')
    expect(container.textContent).toContain('I will come on Sunday')
    expect(button('Translate for me')).toBeUndefined()
    expect(played.join()).toContain('/api/audio/23/en-IN.wav')
  })

  it('sends the same recording again after a failure', async () => {
    vi.spyOn(Recorder.prototype, 'open').mockResolvedValue(undefined)
    vi.spyOn(Recorder.prototype, 'start').mockResolvedValue(undefined)
    vi.spyOn(Recorder.prototype, 'stop').mockResolvedValue({ blob: new Blob(['x']), seconds: 2 } as Recording)
    await renderCall()
    await joinAudio()
    const keys: unknown[] = []
    setFetcher(async (_u, init) => {
      keys.push((init?.body as FormData).get('client_key'))
      if (keys.length === 1) throw new Error('offline')
      return json(200, { ...PAPA_TURN, id: 31, speaker_id: 1, listener_id: 3, transcript: 'Hello Papa' })
    })
    const space = (type: string) => act(async () => void window.dispatchEvent(new KeyboardEvent(type, { code: 'Space', key: ' ' })))
    await space('keydown')
    await flush()
    await space('keyup')
    await flush()
    // A quick tap keeps recording. The second tap sends.
    expect(keys).toHaveLength(0)
    await space('keydown')
    await space('keyup')
    await flush()
    expect(keys).toHaveLength(1)
    await act(async () => button('Send again')!.click())
    await flush()
    expect(keys).toHaveLength(2)
    expect(keys[0]).toBeTruthy()
    expect(keys[1]).toBe(keys[0])
    expect(container.textContent).toContain('Hello Papa')
    expect(button('Send again')).toBeUndefined()
    vi.restoreAllMocks()
  })

  it('says so when my language could not be made', async () => {
    await renderCall()
    await joinAudio()
    played = []
    await push({ type: 'turn', turn: { ...PAPA_TURN, id: 23, rendition_missing: true, audio_url: null, translation: '[ta-IN] x' } })
    await push({
      type: 'error',
      kind: 'rendition',
      speaker_id: 3,
      user_id: 3,
      language: 'en-IN',
      listener_ids: [1],
      error: { code: 'upstream_error', message: 'Translate is down' },
    })
    await flush()
    expect(container.querySelector('.translation.missing')?.textContent).toContain('Not translated into your language')
    expect(container.textContent).not.toContain('[ta-IN] x')
    expect(played).toEqual([])
    expect(container.querySelector('.talk-hint')?.textContent).toContain("couldn't be translated into your language")
  })

  it('lists everyone who heard my turn, and the languages', async () => {
    const mine = {
      ...PAPA_TURN,
      id: 24,
      speaker_id: 1,
      listener_id: 2,
      listener_ids: [2, 3],
      source_language: 'en-IN',
      target_language: 'ta-IN',
      transcript: 'I got the job!',
      translation: 'எனக்கு வேலை கிடைத்தது!',
      renditions: [
        { language: 'ta-IN', listener_ids: [2], voice: 'bulbul' },
        { language: 'hi-IN', listener_ids: [3], voice: 'bulbul' },
      ],
    }
    setFetcher(async () => json(200, groupRoom({ turns: [mine] })))
    await renderCall()
    const bubble = container.querySelector('.bubble.mine')!
    expect(bubble.querySelector('.who')?.textContent).toBe('You')
    expect(bubble.querySelector('.translation')?.textContent).toBe('எனக்கு வேலை கிடைத்தது!')
  })

  it('updates the strip when someone leaves their seat, and drops Leave with one person left', async () => {
    setFetcher(async () => json(200, groupRoom()))
    await renderCall()
    await joinAudio()
    await push({
      type: 'members',
      action: 'left',
      user_id: 3,
      room: groupRoom({ members: [member(ME, 'host'), member(NANI), member(PAPA, 'member', false)], seats_left: 2 }),
    })
    expect(container.querySelector('.call-title strong')?.textContent).toBe('You & Nani')
    expect(container.querySelector('.person-add')?.textContent).toContain('2 seats left')
    expect(button('Leave')).toBeUndefined()
  })

  it('leaves my seat and lets the others stay', async () => {
    const posts: string[] = []
    setFetcher(async (url, init) => {
      if ((init as RequestInit | undefined)?.method === 'POST') posts.push(String(url))
      return json(200, groupRoom())
    })
    const onLeave = vi.fn()
    await renderCall(onLeave)
    await joinAudio()
    await act(async () => button('Leave, others stay')!.click())
    await flush()
    expect(posts.some((u) => u.endsWith('/rooms/FAM234/leave'))).toBe(true)
    expect(onLeave).toHaveBeenCalledTimes(1)
  })

  it('colours the orb for whoever is speaking live', async () => {
    setFetcher(async () =>
      json(200, groupRoom({ users: [ME, NANI, PAPA, DIDI], members: [member(ME, 'host'), member(NANI), member(PAPA), member(DIDI)], seats_left: 0, online: [1, 2, 3, 4] })),
    )
    await renderCall()
    await joinAudio()
    expect(container.querySelector('.person-add')).toBeNull()
    await push({ type: 'live_partial', user_id: 4, text: 'আমি ভালো আছি' })
    expect(container.querySelector('.state-chip')?.getAttribute('data-mode')).toBe('m4')
    expect(container.querySelector('.state-chip')?.textContent).toBe('Didi is speaking')
    const caption = container.querySelector('.live-caption.them')
    expect(caption?.getAttribute('data-tone')).toBe('m4')
    expect(container.querySelector('.person.speaking .person-name')?.textContent).toBe('Didi')
    await push({ type: 'live_state', user_id: 2, on: true })
    await push({ type: 'live_state', user_id: 3, on: true })
    expect(container.querySelector('.live-peer')?.textContent).toBe('Nani & Papa are on live')
  })
})

describe('a full room', () => {
  it('shows "Room is full" instead of the call', async () => {
    setFetcher(async () =>
      json(409, { error: { code: 'room_full', message: 'This call is full. Up to 4 people can be in one call.' } }),
    )
    const onLeave = vi.fn()
    await renderCall(onLeave)
    expect(container.querySelector('h1')?.textContent).toBe('Room is full')
    expect(container.querySelector('.talk-dock')).toBeNull()
    expect(FakeSocket.instances).toHaveLength(0)
    await act(async () => button('Back home')!.click())
    expect(onLeave).toHaveBeenCalledTimes(1)
  })
})
