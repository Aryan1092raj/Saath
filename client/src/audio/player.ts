import { encodeWav } from './wav'
import { levelAt, loudnessEnvelope } from './levels'

export interface QueuedClip {
  key: string | number
  url: string
}

/**
 * Plays incoming turn audio one clip at a time so replies never talk over each
 * other. Browsers block autoplay until a user gesture, so call unlock() from a
 * tap handler before anything is queued.
 */
export class ClipQueue {
  private audio: HTMLAudioElement
  private queue: QueuedClip[] = []
  private current: QueuedClip | null = null
  private unlocked = false
  private retried = false
  // Loudness envelopes for visuals only. Computed from a separate fetch and
  // decode so playback itself is never routed through Web Audio.
  private envelopes = new Map<string | number, Float32Array | null>()

  onChange: ((playingKey: string | number | null) => void) | null = null
  onError: ((clip: QueuedClip) => void) | null = null
  /** The browser blocked playback again (iOS after the tab was in the background); a tap unlocks it. */
  onBlocked: (() => void) | null = null

  constructor() {
    this.audio = new Audio()
    this.audio.preload = 'auto'
    this.audio.addEventListener('ended', () => this.next())
    this.audio.addEventListener('error', () => {
      if (!this.current) return
      // A weak connection can drop one download: try the line once more before skipping it.
      if (!this.retried) {
        this.retried = true
        this.play(this.current)
        return
      }
      this.onError?.(this.current)
      this.next()
    })
  }

  get isUnlocked(): boolean {
    return this.unlocked
  }

  /** Must run inside a user gesture. Plays a tiny silent clip to unlock audio. */
  async unlock(): Promise<boolean> {
    if (this.unlocked) return true
    const silent = new Blob([encodeWav(new Float32Array(1600))], { type: 'audio/wav' })
    const url = URL.createObjectURL(silent)
    try {
      this.audio.src = url
      await this.audio.play()
      this.audio.pause()
      this.unlocked = true
    } catch {
      this.unlocked = false
    } finally {
      URL.revokeObjectURL(url)
      this.audio.removeAttribute('src')
    }
    if (this.unlocked && !this.current) this.next()
    return this.unlocked
  }

  enqueue(clip: QueuedClip): void {
    if (this.current?.key === clip.key || this.queue.some((c) => c.key === clip.key)) return
    this.queue.push(clip)
    if (!this.current && this.unlocked) this.next()
  }

  /** Playback speed, now and for every later clip. Browsers keep the voice's pitch. */
  setRate(rate: number): void {
    this.audio.defaultPlaybackRate = rate // each new `src` starts again from the default
    this.audio.playbackRate = rate
  }

  /** Jump straight to a clip (used for replay buttons). */
  playNow(clip: QueuedClip): void {
    this.queue = this.queue.filter((c) => c.key !== clip.key)
    this.audio.pause()
    this.current = null
    this.queue.unshift(clip)
    this.next()
  }

  /**
   * 0..1 loudness of what is playing right now, for animation. Falls back to a
   * soft synthetic pulse while the clip's envelope is still being worked out.
   */
  getLevel(): number {
    if (!this.current || this.audio.paused) return 0
    const env = this.envelopes.get(this.current.key)
    const t = this.audio.currentTime
    if (env) return levelAt(env, t)
    return 0.35 + 0.2 * Math.sin(t * 9) * Math.sin(t * 3.7)
  }

  private analyse(clip: QueuedClip): void {
    if (this.envelopes.has(clip.key)) return
    const Offline = (globalThis as { OfflineAudioContext?: typeof OfflineAudioContext }).OfflineAudioContext
    if (!Offline || typeof fetch !== 'function') return
    this.envelopes.set(clip.key, null)
    void (async () => {
      try {
        const res = await fetch(clip.url)
        if (!res.ok) return
        const buf = await res.arrayBuffer()
        const decoded = await new Offline(1, 1, 16000).decodeAudioData(buf)
        this.envelopes.set(clip.key, loudnessEnvelope(decoded.getChannelData(0), decoded.sampleRate))
        // Keep memory bounded on long calls.
        if (this.envelopes.size > 40) {
          const oldest = this.envelopes.keys().next().value
          if (oldest !== undefined) this.envelopes.delete(oldest)
        }
      } catch {
        /* visuals fall back to the synthetic pulse */
      }
    })()
  }

  private next(): void {
    const clip = this.queue.shift() ?? null
    this.current = clip
    this.retried = false
    this.onChange?.(clip?.key ?? null)
    if (!clip) return
    this.analyse(clip)
    this.play(clip)
  }

  private play(clip: QueuedClip): void {
    this.audio.src = clip.url
    this.audio.play().catch((err: unknown) => {
      // Autoplay got blocked again (e.g. tab was backgrounded on iOS): keep the
      // clip and wait for the next unlock. Media errors are handled by 'error'.
      if ((err as { name?: string })?.name === 'NotAllowedError') {
        this.unlocked = false
        this.queue.unshift(clip)
        this.current = null
        this.onChange?.(null)
        this.onBlocked?.()
      }
    })
  }

  stop(): void {
    this.queue = []
    this.current = null
    this.audio.pause()
    this.onChange?.(null)
  }
}
