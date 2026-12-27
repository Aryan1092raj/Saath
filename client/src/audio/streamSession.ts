/**
 * Live mode on one device: the mic stream, the live socket and the echo guard
 * wired together. CallRoom creates one when the Live switch goes on and calls
 * stop() when it goes off, the call ends or the screen unmounts.
 */
import { LiveSocket, type LiveHandlers, type LiveStatus } from '../lib/liveApi'
import { HalfDuplexGate, MicStream, silentFrame, type MicLike } from './stream'

export interface LiveSocketLike {
  connect(): void
  sendFrame(frame: ArrayBuffer): boolean
  stop(): void
  close(): void
}

type MicFactory = () => MicLike
type SocketFactory = (url: string, handlers: LiveHandlers) => LiveSocketLike

let micFactory: MicFactory = () => new MicStream()
let socketFactory: SocketFactory = (url, handlers) => new LiveSocket(url, handlers)

/** For tests: swap the mic (jsdom has no Web Audio). Returns the previous factory. */
export function setMicFactory(f: MicFactory): MicFactory {
  const prev = micFactory
  micFactory = f
  return prev
}

/** For tests: swap the socket. Returns the previous factory. */
export function setLiveSocketFactory(f: SocketFactory): SocketFactory {
  const prev = socketFactory
  socketFactory = f
  return prev
}

export interface LiveControllerOptions {
  url: string
  onStatus: (s: LiveStatus) => void
  onEnded: (reason: string, message: string) => void
  onError: (code: string, message: string) => void
  onLevel?: (level: number) => void
  /** Called when the echo guard mutes or unmutes the mic. */
  onMuted?: (muted: boolean) => void
  now?: () => number
}

export class LiveController {
  private mic: MicLike | null = null
  private socket: LiveSocketLike | null = null
  private readonly gate = new HalfDuplexGate()
  private readonly now: () => number
  private muted = false
  private stopped = false
  framesSent = 0
  framesMuted = 0

  constructor(private readonly opts: LiveControllerOptions) {
    this.now = opts.now ?? (() => performance.now())
  }

  /** Open the mic (call from a tap), then the socket. Throws MicError if the mic fails. */
  async start(): Promise<void> {
    this.stopped = false
    const mic = micFactory()
    this.mic = mic
    mic.onLevel = (level) => this.opts.onLevel?.(this.muted ? 0 : level)
    mic.onFrame = (frame) => this.onFrame(frame)
    let lost = false
    mic.onLost = () => {
      lost = true
      this.close()
      this.opts.onEnded('mic_lost', 'Your microphone stopped. Turn Live on again.')
    }
    try {
      await mic.open()
    } catch (err) {
      mic.close()
      this.mic = null
      throw err
    }
    if (this.stopped) {
      mic.close()
      this.mic = null
      return
    }
    this.socket = socketFactory(this.opts.url, {
      onStatus: this.opts.onStatus,
      onError: this.opts.onError,
      onEnded: (reason, message) => {
        // Closing the socket reports 'stopped', which would hide why Live went off.
        if (lost) return
        this.release()
        this.opts.onEnded(reason, message)
      },
    })
    this.socket.connect()
  }

  /** Tell the guard whether the other person's voice is playing on this device. */
  setPlaying(playing: boolean): void {
    this.gate.setPlaying(playing, this.now())
    this.updateMuted()
  }

  private updateMuted(): void {
    const muted = !this.gate.canSend(this.now())
    if (muted !== this.muted) {
      this.muted = muted
      this.opts.onMuted?.(muted)
    }
  }

  private onFrame(frame: ArrayBuffer): void {
    if (!this.socket) return
    this.updateMuted()
    // While muted, send silence instead of nothing so the stream keeps its timing
    // and Saaras still sees the end of a sentence.
    if (this.muted) {
      this.framesMuted++
      this.socket.sendFrame(silentFrame(frame.byteLength / 2))
    } else if (this.socket.sendFrame(frame)) {
      this.framesSent++
    }
  }

  get isMuted(): boolean {
    return this.muted
  }

  private release(): void {
    this.mic?.close()
    this.mic = null
    this.socket = null
  }

  /** Graceful: the server finishes the sentence in progress. */
  stop(): void {
    this.stopped = true
    const socket = this.socket
    this.mic?.close()
    this.mic = null
    socket?.stop()
  }

  /** Immediate: leaving the call or unmounting. */
  close(): void {
    this.stopped = true
    const socket = this.socket
    this.release()
    socket?.close()
  }
}
