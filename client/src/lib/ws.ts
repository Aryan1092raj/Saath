import type { RtcData } from './videoMesh'
import { REACTIONS, type Id, type Reaction, type Turn, type User } from './api'
import { parseShare, type Share } from './shareApi'
import { signedOutByServer, tokenParam, WS_UNAUTHENTICATED } from './session'

export type RoomEvent =
  | { type: 'joined'; user: Partial<User> & { id?: Id }; raw: Record<string, unknown> }
  | { type: 'left'; userId: Id | null; raw: Record<string, unknown> }
  | { type: 'processing'; userId: Id | null; raw: Record<string, unknown> }
  | { type: 'turn'; turn: Turn; raw: Record<string, unknown> }
  | { type: 'ended'; raw: Record<string, unknown> }
  | { type: 'share'; share: Share; raw: Record<string, unknown> }
  | { type: 'share_processing'; userId: Id | null; raw: Record<string, unknown> }
  | { type: 'share_error'; userId: Id | null; message: string; raw: Record<string, unknown> }
  | { type: 'live_partial'; userId: Id | null; text: string; final: boolean; language?: string; raw: Record<string, unknown> }
  | { type: 'live_state'; userId: Id | null; on: boolean; raw: Record<string, unknown> }
  | { type: 'live_error'; userId: Id | null; message: string; raw: Record<string, unknown> }
  | { type: 'reaction'; userId: Id; reaction: Reaction; raw: Record<string, unknown> }
  | { type: 'rtc'; userId: Id; data: RtcData; raw: Record<string, unknown> }
  | { type: 'members'; action: string; userId: Id | null; raw: Record<string, unknown> }
  | { type: 'rendition_error'; speakerId: Id | null; language: string; listenerIds: Id[]; message: string; raw: Record<string, unknown> }

/** `left`: this person left the call, here or in another tab, so the server closed it for good. */
export type SocketStatus = 'connecting' | 'open' | 'reconnecting' | 'closed' | 'left'

/** Same number as WS_SEAT_LEFT in backend/app/routes/rooms.py. */
const WS_SEAT_LEFT = 4410

/** Exponential backoff with jitter: 0.5 s, 1 s, 2 s ... capped at 10 s. */
export function backoffDelay(attempt: number, random: () => number = Math.random): number {
  const base = 500
  const cap = 10_000
  const exp = Math.min(cap, base * 2 ** Math.max(0, attempt))
  return Math.round(exp * (0.75 + random() * 0.5))
}

const idOf = (v: unknown): Id | null => (typeof v === 'number' || typeof v === 'string' ? v : null)

/** The room's copy of one person, by id; an empty object when the room doesn't list them. */
function userFromRoom(room: unknown, id: Id | null): Partial<User> {
  if (id == null || !room || typeof room !== 'object') return {}
  const users = (room as { users?: unknown }).users
  if (!Array.isArray(users)) return {}
  const found = users.find(
    (u): u is Partial<User> => !!u && typeof u === 'object' && String((u as { id?: unknown }).id) === String(id),
  )
  return found ? { ...found } : {}
}

/**
 * Parse a server push. Accepts the event payload either nested
 * ({type:"turn", turn:{...}}) or flat ({type:"turn", id, transcript, ...}).
 */
export function parseRoomEvent(data: string): RoomEvent | null {
  let msg: Record<string, unknown>
  try {
    const parsed = JSON.parse(data) as unknown
    if (!parsed || typeof parsed !== 'object') return null
    msg = parsed as Record<string, unknown>
  } catch {
    return null
  }
  const userId = idOf(msg.user_id) ?? idOf((msg.user as Record<string, unknown> | undefined)?.id) ?? idOf(msg.speaker_id)
  switch (msg.type) {
    case 'joined': {
      // The server sends {type, user_id, room}: the person is found in room.users by id.
      // A nested `user` object is still accepted.
      const user = msg.user && typeof msg.user === 'object' ? (msg.user as Partial<User>) : userFromRoom(msg.room, userId)
      return { type: 'joined', user: { ...user, id: idOf(user.id) ?? userId ?? undefined }, raw: msg }
    }
    case 'left':
      return { type: 'left', userId, raw: msg }
    case 'processing':
      return { type: 'processing', userId, raw: msg }
    case 'turn': {
      const turn = (msg.turn && typeof msg.turn === 'object' ? msg.turn : msg) as Turn
      if (idOf(turn.id) === null) return null
      return { type: 'turn', turn, raw: msg }
    }
    case 'ended':
      return { type: 'ended', raw: msg }
    case 'share': {
      const share = parseShare(msg.share)
      return share ? { type: 'share', share, raw: msg } : null
    }
    case 'share_processing':
      return { type: 'share_processing', userId, raw: msg }
    case 'live_partial':
      return { type: 'live_partial', userId, text: typeof msg.text === 'string' ? msg.text : '', final: msg.final === true, language: typeof msg.language === 'string' ? msg.language : undefined, raw: msg }
    case 'live_state':
      return { type: 'live_state', userId, on: msg.on === true, raw: msg }
    case 'reaction': {
      const reaction = REACTIONS.find((x) => x === msg.reaction)
      return reaction && userId !== null ? { type: 'reaction', userId, reaction, raw: msg } : null
    }
    case 'rtc': {
      const data = msg.data as Partial<RtcData> | undefined
      return userId !== null && typeof data?.kind === 'string' && typeof data.from === 'string'
        ? { type: 'rtc', userId, data: data as RtcData, raw: msg }
        : null
    }
    case 'members':
      // Group calls: someone took or gave up a seat; `room` lists everyone.
      return { type: 'members', action: typeof msg.action === 'string' ? msg.action : '', userId, raw: msg }
    case 'error': {
      if (msg.kind === 'rendition') {
        // One listener language failed; the rest of the call still heard the turn.
        const e = msg.error as { message?: unknown } | undefined
        const ids = Array.isArray(msg.listener_ids) ? msg.listener_ids.map(idOf).filter((x): x is Id => x !== null) : []
        return {
          type: 'rendition_error',
          speakerId: idOf(msg.speaker_id),
          language: typeof msg.language === 'string' ? msg.language : '',
          listenerIds: ids,
          message: typeof e?.message === 'string' ? e.message : 'That message could not be translated.',
          raw: msg,
        }
      }
      if (msg.kind === 'live') {
        const liveErr = msg.error as { message?: unknown } | undefined
        const text = typeof liveErr?.message === 'string' ? liveErr.message : 'A live message could not be translated.'
        return { type: 'live_error', userId, message: text, raw: msg }
      }
      // Only share failures are surfaced; turn errors already reach the speaker over REST.
      if (msg.kind !== 'share') return null
      const err = msg.error as { message?: unknown } | undefined
      const message = typeof err?.message === 'string' ? err.message : 'The photo could not be read.'
      return { type: 'share_error', userId, message, raw: msg }
    }
    default:
      return null
  }
}

export function roomSocketUrl(code: string, userId: Id, loc: Pick<Location, 'protocol' | 'host'> = location): string {
  const proto = loc.protocol === 'https:' ? 'wss:' : 'ws:'
  return `${proto}//${loc.host}/ws/rooms/${encodeURIComponent(code)}?user_id=${encodeURIComponent(String(userId))}${tokenParam()}`
}

const HEARTBEAT_MS = 12_000

/**
 * Pings an open socket and calls `onDead` when nothing comes back in time. A network switch or a
 * sleeping laptop can leave a socket that looks open for minutes and never fires `onclose`.
 */
export class Heartbeat {
  private timer: ReturnType<typeof setTimeout> | null = null
  private waiting = false

  constructor(
    private readonly ws: WebSocket,
    private readonly onDead: () => void,
  ) {
    window.addEventListener('online', this.checkNow)
    document.addEventListener('visibilitychange', this.checkNow)
    this.beat()
  }

  /** Call for every message: any traffic proves the connection is alive. */
  heard(): void {
    this.waiting = false
  }

  stop(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    window.removeEventListener('online', this.checkNow)
    document.removeEventListener('visibilitychange', this.checkNow)
  }

  private readonly checkNow = (): void => {
    if (document.visibilityState === 'hidden') return
    if (this.timer) clearTimeout(this.timer)
    this.waiting = false
    this.beat()
  }

  private beat(): void {
    if (this.waiting) {
      this.stop()
      this.onDead()
      return
    }
    this.waiting = true
    if (this.ws.readyState === 1) this.ws.send(JSON.stringify({ type: 'ping' }))
    this.timer = setTimeout(() => this.beat(), HEARTBEAT_MS)
  }
}

/** Drop a dead socket without waiting for `onclose`, which can take minutes on a lost network. */
export function abandon(ws: WebSocket): void {
  ws.onopen = ws.onmessage = ws.onclose = null
  ws.close()
}

/** WebSocket that reconnects with backoff until close() is called. */
export class RoomSocket {
  private ws: WebSocket | null = null
  private attempt = 0
  private timer: ReturnType<typeof setTimeout> | null = null
  private closedByUs = false
  private heartbeat: Heartbeat | null = null

  constructor(
    private readonly url: string,
    private readonly onEvent: (e: RoomEvent) => void,
    private readonly onStatus: (s: SocketStatus) => void,
  ) {}

  connect(): void {
    this.closedByUs = false
    this.open()
  }

  private open(): void {
    this.onStatus(this.attempt === 0 ? 'connecting' : 'reconnecting')
    let ws: WebSocket
    try {
      ws = new WebSocket(this.url)
    } catch {
      this.schedule()
      return
    }
    this.ws = ws
    ws.onopen = () => {
      this.attempt = 0
      this.onStatus('open')
      this.heartbeat = new Heartbeat(ws, () => {
        abandon(ws)
        this.ws = null
        this.schedule()
      })
    }
    ws.onmessage = (e) => {
      this.heartbeat?.heard()
      if (typeof e.data !== 'string') return
      const event = parseRoomEvent(e.data)
      if (event) this.onEvent(event)
    }
    ws.onclose = (e?: CloseEvent) => {
      this.heartbeat?.stop()
      this.ws = null
      if (e?.code === WS_UNAUTHENTICATED) {
        // The sign-in is gone: retrying can't help. The app returns to Welcome.
        this.closedByUs = true
        this.onStatus('closed')
        signedOutByServer()
        return
      }
      if (!this.closedByUs && e?.code === WS_SEAT_LEFT) {
        this.closedByUs = true
        this.onStatus('left')
        return
      }
      if (this.closedByUs) this.onStatus('closed')
      else this.schedule()
    }
    ws.onerror = () => {
      // onclose follows and handles reconnecting
    }
  }

  private schedule(): void {
    if (this.closedByUs) return
    this.onStatus('reconnecting')
    const delay = backoffDelay(this.attempt++)
    this.timer = setTimeout(() => this.open(), delay)
  }

  /** Dropped while the connection is down; whoever sends has to cope with that. */
  send(message: Record<string, unknown>): void {
    if (this.ws?.readyState === 1) this.ws.send(JSON.stringify(message))
  }

  close(): void {
    this.closedByUs = true
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    this.heartbeat?.stop()
    this.ws?.close()
    this.ws = null
    this.onStatus('closed')
  }
}
