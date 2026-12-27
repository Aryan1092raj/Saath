import '../test/failOnConsole'
import { afterEach, describe, expect, it } from 'vitest'
import type { LiveHandlers } from '../lib/liveApi'
import type { MicLike } from './stream'
import { LiveController, setLiveSocketFactory, setMicFactory, type LiveSocketLike } from './streamSession'

class FakeMic implements MicLike {
  onFrame: ((f: ArrayBuffer) => void) | null = null
  onLevel: ((l: number) => void) | null = null
  onLost: (() => void) | null = null
  opened = false
  closed = false
  constructor(private readonly fail?: Error) {}
  async open() {
    if (this.fail) throw this.fail
    this.opened = true
  }
  close() {
    this.closed = true
  }
  emit(value: number) {
    const buf = new ArrayBuffer(3200)
    new DataView(buf).setInt16(0, value, true)
    this.onFrame?.(buf)
  }
}

class FakeLiveSocket implements LiveSocketLike {
  frames: ArrayBuffer[] = []
  connected = false
  stopped = false
  closed = false
  constructor(
    readonly url: string,
    readonly handlers: LiveHandlers,
  ) {}
  connect() {
    this.connected = true
  }
  sendFrame(f: ArrayBuffer) {
    this.frames.push(f)
    return true
  }
  stop() {
    this.stopped = true
  }
  close() {
    this.closed = true
    this.handlers.onEnded('stopped', '') // as LiveSocket does
  }
}

const restore: (() => void)[] = []
afterEach(() => {
  restore.splice(0).forEach((f) => f())
})

function setup(fail?: Error) {
  const mic = new FakeMic(fail)
  let socket: FakeLiveSocket | null = null
  const prevMic = setMicFactory(() => mic)
  const prevSock = setLiveSocketFactory((url, h) => (socket = new FakeLiveSocket(url, h)))
  restore.push(() => setMicFactory(prevMic), () => setLiveSocketFactory(prevSock))
  let t = 0
  const muted: boolean[] = []
  const endedWith: string[] = []
  const ctl = new LiveController({
    url: 'ws://x/ws/live/ABC123?user_id=1',
    onStatus: () => {},
    onEnded: (r) => endedWith.push(r),
    onError: () => {},
    onMuted: (m) => muted.push(m),
    now: () => t,
  })
  return {
    ctl,
    mic,
    socket: () => socket!,
    muted,
    endedWith,
    tick: (ms: number) => {
      t += ms
    },
  }
}

const firstSample = (f: ArrayBuffer) => new DataView(f).getInt16(0, true)

describe('LiveController', () => {
  it('opens the mic then the socket and forwards frames', async () => {
    const s = setup()
    await s.ctl.start()
    expect(s.mic.opened).toBe(true)
    expect(s.socket().connected).toBe(true)
    expect(s.socket().url).toContain('/ws/live/ABC123')
    s.mic.emit(1234)
    expect(s.socket().frames.map(firstSample)).toEqual([1234])
  })

  it('sends silence while a reply plays, and for a short tail after', async () => {
    const s = setup()
    await s.ctl.start()
    s.ctl.setPlaying(true)
    s.mic.emit(5000)
    expect(firstSample(s.socket().frames.at(-1)!)).toBe(0)
    expect(s.ctl.isMuted).toBe(true)
    s.tick(1000)
    s.ctl.setPlaying(false)
    s.tick(100)
    s.mic.emit(5000)
    expect(firstSample(s.socket().frames.at(-1)!)).toBe(0)
    s.tick(400)
    s.mic.emit(5000)
    expect(firstSample(s.socket().frames.at(-1)!)).toBe(5000)
    expect(s.muted).toEqual([true, false])
    expect(s.ctl.framesMuted).toBe(2)
    expect(s.ctl.framesSent).toBe(1)
  })

  it('stop closes the mic and asks the socket to finish; server end releases it', async () => {
    const s = setup()
    await s.ctl.start()
    s.ctl.stop()
    expect(s.mic.closed).toBe(true)
    expect(s.socket().stopped).toBe(true)
    s.socket().handlers.onEnded('stopped', '')
    expect(s.endedWith).toEqual(['stopped'])
  })

  it('a lost microphone closes the socket and ends once, with the reason', async () => {
    const s = setup()
    await s.ctl.start()
    s.mic.onLost?.()
    expect(s.mic.closed).toBe(true)
    expect(s.socket().closed).toBe(true)
    expect(s.endedWith).toEqual(['mic_lost'])
  })

  it('a mic failure throws and opens no socket', async () => {
    const s = setup(new Error('denied'))
    await expect(s.ctl.start()).rejects.toThrow('denied')
    expect(s.mic.closed).toBe(true)
    expect(s.socket()).toBeNull()
  })
})
