// @vitest-environment jsdom
import '../test/failOnConsole'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api, setFetcher } from './api'
import { careApi, setCareFetcher } from './careApi'
import { familyApi, setFamilyFetcher } from './familyApi'
import { liveSocketUrl } from './liveApi'
import { roomSocketUrl, RoomSocket } from './ws'
import {
  authInit,
  clearSession,
  getToken,
  hasLegacySignIn,
  loadSession,
  noteStatus,
  onSignedOut,
  saveSession,
  tokenParam,
  updateSessionUser,
} from './session'
import { loadUser } from './storage'

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

const user = { id: 7, name: 'Asha', language: 'hi-IN', voice_id: null }
const loc = { protocol: 'https:', host: 'saath.example' }

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  window.history.replaceState(null, '', '/')
})
afterEach(() => {
  setFetcher((...args) => fetch(...args))
  setFamilyFetcher((...args) => fetch(...args))
  setCareFetcher((...args) => fetch(...args))
  vi.unstubAllGlobals()
})

describe('session storage', () => {
  it('keeps a second phone tab from replacing or signing out the first tab', () => {
    saveSession({ user, token: 'first-tab' })
    window.history.replaceState(null, '', '/?as=second')
    saveSession({ user: { ...user, id: 8, name: 'Maa' }, token: 'second-tab' })

    expect(loadSession()?.token).toBe('second-tab')
    expect(JSON.parse(localStorage.getItem('saath.session')!).token).toBe('first-tab')

    noteStatus(401)
    expect(loadSession()).toBeNull()
    expect(JSON.parse(localStorage.getItem('saath.session')!).token).toBe('first-tab')
    window.history.replaceState(null, '', '/')
    sessionStorage.clear()
    expect(loadSession()?.token).toBe('first-tab')

    window.history.replaceState(null, '', '/?as=second')
    clearSession()
    expect(JSON.parse(localStorage.getItem('saath.session')!).token).toBe('first-tab')
    window.history.replaceState(null, '', '/')
    sessionStorage.clear()
    expect(loadSession()?.token).toBe('first-tab')
  })

  it('keeps the user and token together', () => {
    saveSession({ user, token: 'abc' })
    expect(loadSession()).toEqual({ user, token: 'abc' })
    expect(getToken()).toBe('abc')
    expect(loadUser()).toEqual(user)
    updateSessionUser({ ...user, name: 'Asha D' })
    expect(loadSession()).toEqual({ user: { ...user, name: 'Asha D' }, token: 'abc' })
  })

  it('treats a user saved before sessions as signed out', () => {
    localStorage.setItem('saath.user', JSON.stringify(user))
    expect(loadUser()).toBeNull()
    expect(hasLegacySignIn()).toBe(true)
    saveSession({ user, token: 'abc' })
    expect(hasLegacySignIn()).toBe(false)
    expect(localStorage.getItem('saath.user')).toBeNull()
  })

  it('ignores a broken or tokenless session', () => {
    localStorage.setItem('saath.session', '{nope')
    expect(loadSession()).toBeNull()
    localStorage.setItem('saath.session', JSON.stringify({ user }))
    expect(loadSession()).toBeNull()
    expect(loadUser()).toBeNull()
  })
})

describe('auth headers', () => {
  it('adds the token only when signed in', () => {
    expect(authInit({ method: 'GET' }).headers).toEqual({ Accept: 'application/json' })
    saveSession({ user, token: 'abc' })
    expect(authInit({ headers: { 'Content-Type': 'application/json' } }).headers).toEqual({
      Accept: 'application/json',
      Authorization: 'Bearer abc',
      'Content-Type': 'application/json',
    })
  })

  it('every fetcher sends it', async () => {
    saveSession({ user, token: 'abc' })
    const seen: (string | undefined)[] = []
    const capture = async (_url: RequestInfo | URL, init?: RequestInit) => {
      seen.push((init?.headers as Record<string, string>).Authorization)
      return json(200, { calls: [], family: [], notes: [], inbox: [], sent: [], unread: 0 })
    }
    setFetcher(capture)
    setFamilyFetcher(capture)
    setCareFetcher(capture)
    await api.pastCalls(7)
    await familyApi.family(7)
    await careApi.forUser(7).catch(() => undefined)
    expect(seen).toEqual(['Bearer abc', 'Bearer abc', 'Bearer abc'])
  })

  it('puts the token on socket URLs', () => {
    expect(tokenParam()).toBe('')
    saveSession({ user, token: 'a b' })
    expect(roomSocketUrl('ABC234', 7, loc)).toBe('wss://saath.example/ws/rooms/ABC234?user_id=7&token=a%20b')
    expect(liveSocketUrl('ABC234', 7, loc)).toBe('wss://saath.example/ws/live/ABC234?user_id=7&token=a%20b')
  })
})

describe('signed out by the server', () => {
  it('a 401 clears the session and tells the app once', async () => {
    saveSession({ user, token: 'old' })
    const heard = vi.fn()
    const stop = onSignedOut(heard)
    setFetcher(async () => json(401, { error: { code: 'unauthenticated', message: 'Please sign in again' } }))
    await expect(api.pastCalls(7)).rejects.toMatchObject({ code: 'unauthenticated' })
    await expect(api.nextCall(7)).rejects.toBeTruthy()
    expect(loadSession()).toBeNull()
    expect(heard).toHaveBeenCalledTimes(1)
    stop()
  })

  it('other errors keep the session', () => {
    saveSession({ user, token: 'abc' })
    noteStatus(403)
    noteStatus(500)
    expect(getToken()).toBe('abc')
  })

  it('a room socket closed with 4401 stops retrying and signs out', () => {
    saveSession({ user, token: 'abc' })
    const sockets: { onclose: ((e: { code: number }) => void) | null }[] = []
    class FakeSocket {
      onopen = null
      onmessage = null
      onclose: ((e: { code: number }) => void) | null = null
      onerror = null
      constructor() {
        sockets.push(this)
      }
      close() {}
    }
    vi.stubGlobal('WebSocket', FakeSocket)
    const heard = vi.fn()
    const stop = onSignedOut(heard)
    const statuses: string[] = []
    const s = new RoomSocket('wss://x', () => undefined, (st) => statuses.push(st))
    s.connect()
    sockets[0].onclose?.({ code: 4401 })
    expect(statuses.at(-1)).toBe('closed')
    expect(sockets).toHaveLength(1)
    expect(heard).toHaveBeenCalledTimes(1)
    stop()
  })
})

describe('sign-in replies', () => {
  it('createUser keeps the token and returns the user without it', async () => {
    setFetcher(async () => json(200, { ...user, token: 'fresh' }))
    const u = await api.createUser('Asha', 'hi-IN')
    expect(u).toEqual(user)
    expect(loadSession()).toEqual({ user, token: 'fresh' })
  })
})
