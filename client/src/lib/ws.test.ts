// @vitest-environment jsdom
import '../test/failOnConsole'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { backoffDelay, parseRoomEvent, RoomSocket, roomSocketUrl } from './ws'

describe('RoomSocket heartbeat', () => {
  class FakeWs {
    static all: FakeWs[] = []
    readyState = 1
    onopen: (() => void) | null = null
    onmessage: ((e: { data: string }) => void) | null = null
    onclose: ((e: { code: number }) => void) | null = null
    constructor() {
      FakeWs.all.push(this)
    }
    send() {}
    close() {
      this.readyState = 2 // a half-open socket never gets to onclose
    }
  }

  beforeEach(() => {
    vi.useFakeTimers()
    FakeWs.all = []
    vi.stubGlobal('WebSocket', FakeWs)
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('stays connected while pongs come back', () => {
    const sock = new RoomSocket('ws://x', () => undefined, () => undefined)
    sock.connect()
    FakeWs.all[0].onopen?.()
    for (let i = 0; i < 10; i++) {
      FakeWs.all[0].onmessage?.({ data: '{"type":"pong"}' })
      vi.advanceTimersByTime(12_000)
    }
    expect(FakeWs.all).toHaveLength(1)
    sock.close()
  })

  it('reconnects when a socket goes silent without closing', () => {
    const statuses: string[] = []
    const sock = new RoomSocket('ws://x', () => undefined, (s) => statuses.push(s))
    sock.connect()
    FakeWs.all[0].onopen?.()
    vi.advanceTimersByTime(12_000)
    expect(statuses.at(-1)).toBe('reconnecting')
    vi.advanceTimersByTime(10_000)
    expect(FakeWs.all).toHaveLength(2)
    sock.close()
  })
})

describe('backoffDelay', () => {
  it('doubles and caps', () => {
    const mid = () => 0.5 // no jitter
    expect(backoffDelay(0, mid)).toBe(500)
    expect(backoffDelay(1, mid)).toBe(1000)
    expect(backoffDelay(3, mid)).toBe(4000)
    expect(backoffDelay(20, mid)).toBe(10000)
  })
  it('jitters within plus or minus 25 percent', () => {
    expect(backoffDelay(2, () => 0)).toBe(1500)
    expect(backoffDelay(2, () => 1)).toBe(2500)
  })
})

describe('parseRoomEvent', () => {
  it('reads nested and flat turns', () => {
    const nested = parseRoomEvent(JSON.stringify({ type: 'turn', turn: { id: 4, transcript: 'hi' } }))
    const flat = parseRoomEvent(JSON.stringify({ type: 'turn', id: 5, transcript: 'yo' }))
    expect(nested?.type === 'turn' && nested.turn.id).toBe(4)
    expect(flat?.type === 'turn' && flat.turn.id).toBe(5)
  })
  it('reads processing and joined', () => {
    const p = parseRoomEvent('{"type":"processing","user_id":2}')
    expect(p?.type === 'processing' && p.userId).toBe(2)
    const j = parseRoomEvent('{"type":"joined","user":{"id":3,"name":"Nani","language":"ta-IN"}}')
    expect(j?.type === 'joined' && j.user.name).toBe('Nani')
  })
  it('takes the joined person from the room the server sends', () => {
    const msg = {
      type: 'joined',
      user_id: 3,
      room: {
        code: 'ABC123',
        users: [
          { id: 1, name: 'Aryan', language: 'en-IN', voice_id: null },
          { id: 3, name: 'Nani', language: 'ta-IN', voice_id: null },
        ],
        online: [1, 3],
      },
    }
    const j = parseRoomEvent(JSON.stringify(msg))
    expect(j?.type).toBe('joined')
    if (j?.type !== 'joined') return
    expect(j.user).toEqual({ id: 3, name: 'Nani', language: 'ta-IN', voice_id: null })
    expect('room' in j.user).toBe(false)
    const unknown = parseRoomEvent(JSON.stringify({ ...msg, user_id: 9 }))
    expect(unknown?.type === 'joined' && unknown.user).toEqual({ id: 9 })
  })
  it('ignores junk', () => {
    expect(parseRoomEvent('not json')).toBeNull()
    expect(parseRoomEvent('{"type":"mystery"}')).toBeNull()
    expect(parseRoomEvent('{"type":"turn"}')).toBeNull()
  })
})

describe('roomSocketUrl', () => {
  it('uses wss on https', () => {
    expect(roomSocketUrl('ABC123', 9, { protocol: 'https:', host: 'saath.app' })).toBe(
      'wss://saath.app/ws/rooms/ABC123?user_id=9',
    )
    expect(roomSocketUrl('ABC123', 9, { protocol: 'http:', host: 'localhost:5173' })).toBe(
      'ws://localhost:5173/ws/rooms/ABC123?user_id=9',
    )
  })
})
