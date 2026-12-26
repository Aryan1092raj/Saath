/**
 * Live mode socket (`/ws/live/{code}?user_id=&token=`, see docs/CONTRACT.md "Live mode").
 * Sends `{type:"start"}` on open, then raw PCM16 frames as binary; `stop()` asks
 * the server to finish the last sentence and close. Reconnects with backoff
 * when the connection drops, but not when the server ended live mode on purpose.
 */
import type { Id } from './api'
import { abandon, Heartbeat, backoffDelay } from './ws'
import { signedOutByServer, tokenParam, WS_UNAUTHENTICATED } from './session'

export type LiveStatus = 'connecting' | 'live' | 'reconnecting' | 'off'

/** Why the server ended live mode. These never reconnect by themselves. */
export const FINAL_REASONS = new Set(['stopped', 'idle', 'too_long', 'replaced', 'ended', 'error'])

/** Close codes the server uses for a refused socket (room missing, not a member, wrong state). */
const REFUSED_CODES = new Set([4403, 4404, 4409, 4429, 4503])

export type LiveServerEvent =
  | { type: 'live_ready'; language: string | null }
  | { type: 'live_closed'; reason: string; message: string }
  | { type: 'error'; code: string; message: string }
  | { type: 'pong' }

export function parseLiveEvent(data: string): LiveServerEvent | null {
  let msg: Record<string, unknown>
  try {
    const parsed = JSON.parse(data) as unknown
    if (!parsed || typeof parsed !== 'object') return null
    msg = parsed as Record<string, unknown>
  } catch {
    return null
  }
  switch (msg.type) {
    case 'live_ready':
      return { type: 'live_ready', language: typeof msg.language_code === 'string' ? msg.language_code : null }
    case 'live_closed':
      return {
        type: 'live_closed',
        reason: typeof msg.reason === 'string' ? msg.reason : 'stopped',
        message: typeof msg.message === 'string' ? msg.message : '',
      }
    case 'error': {
      const err = (msg.error ?? {}) as { code?: unknown; message?: unknown }
      return {
        type: 'error',
        code: typeof err.code === 'string' ? err.code : 'unknown',
        message: typeof err.message === 'string' ? err.message : 'Live mode had a problem.',
      }
    }
    case 'pong':
      return { type: 'pong' }
    default:
      return null
  }
}

export function liveSocketUrl(code: string, userId: Id, loc: Pick<Location, 'protocol' | 'host'> = location): string {
  const proto = loc.protocol === 'https:' ? 'wss:' : 'ws:'
  return `${proto}//${loc.host}/ws/live/${encodeURIComponent(code)}?user_id=${encodeURIComponent(String(userId))}${tokenParam()}`
}

export interface LiveHandlers {
  onStatus: (s: LiveStatus) => void
  /** Live mode ended for good (stopped, idle, error...). */
  onEnded: (reason: string, message: string) => void
  onError: (code: string, message: string) => void
}

/** Hand the socket no more than this at once; the rest waits in the backlog. */
const MAX_BUFFERED_BYTES = 64_000
/** Speech kept while there is no connection: 30 s of 16 kHz PCM16. The oldest goes first. */
const MAX_BACKLOG_BYTES = 960_000
const MAX_RECONNECTS = 5

export class LiveSocket {
  private ws: WebSocket | null = null
  private attempt = 0
  private timer: ReturnType<typeof setTimeout> | null = null
  private stopTimer: ReturnType<typeof setTimeout> | null = null
  private stopping = false
  private finished = false
  private ready = false
  private readyAt = 0
  private lastError: { code: string; message: string } | null = null
  private heartbeat: Heartbeat | null = null
  private backlog: ArrayBuffer[] = []
  private backlogBytes = 0
  dropped = 0

  constructor(
    private readonly url: string,
    private readonly handlers: LiveHandlers,
  ) {}

  get isReady(): boolean {
    return this.ready
  }

  connect(): void {
    this.stopping = false
    this.finished = false
    this.open()
  }

  private open(): void {
    this.ready = false
    this.handlers.onStatus(this.attempt === 0 ? 'connecting' : 'reconnecting')
    let ws: WebSocket
    try {
      ws = new WebSocket(this.url)
    } catch {
      this.schedule()
      return
    }
    ws.binaryType = 'arraybuffer'
    this.ws = ws
    ws.onopen = () => {
      ws.send(JSON.stringify({ type: 'start' }))
    }
    ws.onmessage = (e: MessageEvent) => {
      this.heartbeat?.heard()
      if (typeof e.data !== 'string') return
      const event = parseLiveEvent(e.data)
      if (!event) return
      if (event.type === 'live_ready') {
        this.ready = true
        this.readyAt = Date.now()
        this.handlers.onStatus('live')
        this.drain()
        this.heartbeat?.stop()
        this.heartbeat = new Heartbeat(ws, () => {
          abandon(ws)
          this.disconnected(ws)
          this.schedule()
        })
      } else if (event.type === 'error') {
        this.lastError = { code: event.code, message: event.message }
        this.handlers.onError(event.code, event.message)
      } else if (event.type === 'live_closed') {
        if (FINAL_REASONS.has(event.reason)) this.finish(event.reason, event.message)
      }
    }
    ws.onclose = (e: CloseEvent) => {
      this.disconnected(ws)
      if (this.finished) return
      if (this.stopping) {
        this.finish('stopped', '')
        return
      }
      if (e?.code === WS_UNAUTHENTICATED) {
        this.finish('error', 'Please sign in again.')
        signedOutByServer()
        return
      }
      if (REFUSED_CODES.has(e?.code)) {
        this.finish('error', this.lastError?.message ?? 'Live mode could not start.')
        return
      }
      this.schedule()
    }
    ws.onerror = () => {
      // onclose follows
    }
  }

  private disconnected(ws: WebSocket): void {
    this.heartbeat?.stop()
    if (this.ws === ws) this.ws = null
    this.ready = false
    // Only a connection that stayed up a while earns a fresh set of retries.
    if (this.readyAt && Date.now() - this.readyAt > 10_000) this.attempt = 0
    this.readyAt = 0
  }

  private schedule(): void {
    if (this.finished || this.stopping) return
    if (this.attempt >= MAX_RECONNECTS) {
      this.finish('error', 'Lost the live connection. Turn Live on to try again.')
      return
    }
    this.handlers.onStatus('reconnecting')
    const delay = backoffDelay(this.attempt++)
    this.timer = setTimeout(() => this.open(), delay)
  }

  private finish(reason: string, message: string): void {
    if (this.finished) return
    this.finished = true
    this.ready = false
    this.backlog = []
    this.backlogBytes = 0
    this.heartbeat?.stop()
    if (this.timer) clearTimeout(this.timer)
    if (this.stopTimer) clearTimeout(this.stopTimer)
    this.timer = null
    this.stopTimer = null
    const ws = this.ws
    this.ws = null
    try {
      ws?.close()
    } catch {
      /* already closed */
    }
    this.handlers.onStatus('off')
    this.handlers.onEnded(reason, message)
  }

  /** Send one PCM16 frame, or keep it until the connection is back. True when nothing is waiting. */
  sendFrame(frame: ArrayBuffer): boolean {
    if (this.finished || this.stopping) return false
    this.backlog.push(frame)
    this.backlogBytes += frame.byteLength
    while (this.backlogBytes > MAX_BACKLOG_BYTES) {
      this.backlogBytes -= this.backlog.shift()!.byteLength
      this.dropped++
    }
    this.drain()
    return this.backlog.length === 0
  }

  private drain(): void {
    const ws = this.ws
    if (!ws || !this.ready) return
    while (this.backlog.length && ws.readyState === 1 && ws.bufferedAmount <= MAX_BUFFERED_BYTES) {
      const frame = this.backlog.shift()!
      this.backlogBytes -= frame.byteLength
      ws.send(frame)
    }
  }

  /** Ask the server to finish the current sentence, then close. Gives up waiting after 5 s. */
  stop(): void {
    if (this.finished || this.stopping) return
    this.stopping = true
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    const ws = this.ws
    if (ws && ws.readyState === 1) {
      try {
        ws.send(JSON.stringify({ type: 'stop' }))
      } catch {
        /* closing anyway */
      }
      this.stopTimer = setTimeout(() => this.finish('stopped', ''), 5000)
    } else {
      this.finish('stopped', '')
    }
  }

  /** Close right away without waiting (leaving the call, unmount). */
  close(): void {
    if (this.finished) return
    this.stopping = true
    const ws = this.ws
    if (ws && ws.readyState === 1) {
      try {
        ws.send(JSON.stringify({ type: 'stop' }))
      } catch {
        /* ignore */
      }
    }
    this.finish('stopped', '')
  }
}
