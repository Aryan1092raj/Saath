// @vitest-environment jsdom
import '../test/failOnConsole'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LiveSocket, liveSocketUrl, parseLiveEvent, type LiveStatus } from './liveApi'
import { parseRoomEvent } from './ws'

class FakeWs {
  static instances: FakeWs[] = []
  readyState = 0
  bufferedAmount = 0
  binaryType = 'blob'
  sent: unknown[] = []
  closed = false
  onopen: (() => void) | null = null
  onmessage: ((e: { data: unknown }) => void) | null = null
  onclose: ((e: { code: number }) => void) | null = null
  onerror: (() => void) | null = null
  constructor(readonly url: string) {
    FakeWs.instances.push(this)
  }
  send(data: unknown) {
    this.sent.push(data)
  }
  close() {
    this.closed = true
    this.readyState = 3
  }
  // test helpers
  open() {
    this.readyState = 1
    this.onopen?.()
  }
  push(msg: unknown) {
    this.onmessage?.({ data: JSON.stringify(msg) })
  }
  drop(code = 1006) {
    this.readyState = 3
    this.onclose?.({ code })
  }
}

let statuses: LiveStatus[]
let ended: [string, string][]
let errors: [string, string][]

function make() {
  const sock = new LiveSocket('ws://x/ws/live/ABC123?user_id=1', {
    onStatus: (s) => statuses.push(s),
    onEnded: (r, m) => ended.push([r, m]),
    onError: (c, m) => errors.push([c, m]),
  })
  sock.connect()
  return sock
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('WebSocket', FakeWs)
  FakeWs.instances = []
  statuses = []
  ended = []
  errors = []
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('liveSocketUrl', () => {
  it('builds ws and wss urls', () => {
    expect(liveSocketUrl('AB C', 7, { protocol: 'https:', host: 'saath.app' })).toBe('wss://saath.app/ws/live/AB%20C?user_id=7')
    expect(liveSocketUrl('ABC123', 1, { protocol: 'http:', host: 'localhost:5173' })).toBe('ws://localhost:5173/ws/live/ABC123?user_id=1')
  })
})

describe('LiveSocket', () => {
  it('starts on open and sends frames only once ready', () => {
    const sock = make()
    const ws = FakeWs.instances[0]
    expect(ws.binaryType).toBe('arraybuffer')
    ws.open()
    expect(ws.sent).toEqual([JSON.stringify({ type: 'start' })])
    const early = new ArrayBuffer(3200)
    expect(sock.sendFrame(early)).toBe(false)
    ws.push({ type: 'live_ready', language_code: 'hi-IN' })
    expect(ws.sent).toContain(early)
    expect(statuses.at(-1)).toBe('live')
    expect(sock.sendFrame(new ArrayBuffer(3200))).toBe(true)
    expect(ws.sent.at(-1)).toBeInstanceOf(ArrayBuffer)

    ws.bufferedAmount = 100_000
    expect(sock.sendFrame(new ArrayBuffer(3200))).toBe(false)
    expect(sock.dropped).toBe(0)
  })

  it('keeps what was said while reconnecting, in order, up to 30 seconds', () => {
    const sock = make()
    const [first] = FakeWs.instances
    first.open()
    first.push({ type: 'live_ready' })
    first.drop()
    const said = [1, 2, 3].map((n) => new Uint8Array([n, 0]).buffer)
    said.forEach((f) => sock.sendFrame(f))
    vi.advanceTimersByTime(20_000)
    const again = FakeWs.instances[1]
    again.open()
    expect(again.sent).toHaveLength(1)
    again.push({ type: 'live_ready' })
    expect(again.sent.filter((m) => m instanceof ArrayBuffer)).toEqual(said)

    again.drop()
    for (let i = 0; i < 31; i++) sock.sendFrame(new ArrayBuffer(32_000))
    expect(sock.dropped).toBe(1)
  })

  it('reconnects with backoff when the connection drops', () => {
    make()
    FakeWs.instances[0].open()
    FakeWs.instances[0].push({ type: 'live_ready' })
    FakeWs.instances[0].drop()
    expect(statuses.at(-1)).toBe('reconnecting')
    vi.advanceTimersByTime(20_000)
    expect(FakeWs.instances).toHaveLength(2)
    FakeWs.instances[1].open()
    expect(FakeWs.instances[1].sent).toEqual([JSON.stringify({ type: 'start' })])
    expect(ended).toEqual([])
  })

  it('gives up after a few failed reconnects', () => {
    make()
    for (let i = 0; i < 6; i++) {
      FakeWs.instances.at(-1)!.drop()
      vi.advanceTimersByTime(20_000)
    }
    expect(ended.at(-1)?.[0]).toBe('error')
    expect(statuses.at(-1)).toBe('off')
  })

  it('does not reconnect after the server ends live mode on purpose', () => {
    make()
    const ws = FakeWs.instances[0]
    ws.open()
    ws.push({ type: 'live_ready' })
    ws.push({ type: 'live_closed', reason: 'idle', message: 'Live mode stopped after a minute of silence.' })
    ws.drop(1000)
    vi.advanceTimersByTime(20_000)
    expect(FakeWs.instances).toHaveLength(1)
    expect(ended).toEqual([['idle', 'Live mode stopped after a minute of silence.']])
  })

  it('reports errors and treats a refused socket as final', () => {
    make()
    const ws = FakeWs.instances[0]
    ws.open()
    ws.push({ type: 'error', error: { code: 'not_in_room', message: 'Join the room first' } })
    ws.drop(4403)
    expect(errors).toEqual([['not_in_room', 'Join the room first']])
    expect(ended).toEqual([['error', 'Join the room first']])
  })

  it('stop asks the server to finish, then ends when it closes', () => {
    const sock = make()
    const ws = FakeWs.instances[0]
    ws.open()
    ws.push({ type: 'live_ready' })
    sock.stop()
    expect(ws.sent.at(-1)).toBe(JSON.stringify({ type: 'stop' }))
    expect(ended).toEqual([])
    ws.push({ type: 'live_closed', reason: 'stopped' })
    expect(ended).toEqual([['stopped', '']])
    expect(ws.closed).toBe(true)
  })

  it('stop gives up waiting after 5 s', () => {
    const sock = make()
    FakeWs.instances[0].open()
    FakeWs.instances[0].push({ type: 'live_ready' })
    sock.stop()
    vi.advanceTimersByTime(5000)
    expect(ended).toEqual([['stopped', '']])
  })
})

describe('live events', () => {
  it('parses live socket events defensively', () => {
    expect(parseLiveEvent('{"type":"live_ready","language_code":"ta-IN"}')).toEqual({ type: 'live_ready', language: 'ta-IN' })
    expect(parseLiveEvent('{"type":"live_closed"}')).toEqual({ type: 'live_closed', reason: 'stopped', message: '' })
    expect(parseLiveEvent('{"type":"error"}')).toEqual({ type: 'error', code: 'unknown', message: 'Live mode had a problem.' })
    expect(parseLiveEvent('nope')).toBeNull()
    expect(parseLiveEvent('{"type":"other"}')).toBeNull()
  })

  it('parses live events on the room socket', () => {
    expect(parseRoomEvent('{"type":"live_partial","user_id":2,"text":"vanakkam"}')).toMatchObject({
      type: 'live_partial', userId: 2, text: 'vanakkam', final: false,
    })
    expect(parseRoomEvent('{"type":"live_partial","user_id":2,"text":"","final":true}')).toMatchObject({ text: '', final: true })
    expect(parseRoomEvent('{"type":"live_state","user_id":2,"on":true}')).toMatchObject({ type: 'live_state', on: true })
    expect(parseRoomEvent('{"type":"error","kind":"live","user_id":2,"error":{"code":"rate_limited","message":"slow"}}')).toMatchObject({
      type: 'live_error', userId: 2, message: 'slow',
    })
    // Plain turn errors still stay quiet on the room socket.
    expect(parseRoomEvent('{"type":"error","user_id":2,"error":{"code":"x","message":"y"}}')).toBeNull()
  })
})
