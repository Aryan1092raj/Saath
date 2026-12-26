import { encodeWav } from './wav'
import { levelAt, loudnessEnvelope } from './levels'

export interface QueuedClip {
  key: string | number
  /** Null when Sarvam could not make the voice: the device reads `say` instead. */
  url: string | null
  say?: { text: string; language: string }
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
  private rate = 1
  private speechTimer: ReturnType<typeof setTimeout> | null = null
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
    this.audio.addEventListener('ended', () => {
      if (this.current?.url) this.next()
    })
    this.audio.addEventListener('error', () => {
      if (!this.current?.url) return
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
    this.rate = rate
    this.audio.defaultPlaybackRate = rate // each new `src` starts again from the default
    this.audio.playbackRate = rate
  }

  /** Jump straight to a clip (used for replay buttons). */
  playNow(clip: QueuedClip): void {
    this.queue = this.queue.filter((c) => c.key !== clip.key)
    this.audio.pause()
    this.hush()
    this.current = null
    this.queue.unshift(clip)
    this.next()
  }

  /**
   * 0..1 loudness of what is playing right now, for animation. Falls back to a
   * soft synthetic pulse while the clip's envelope is still being worked out.
   */
  getLevel(): number {
    if (!this.current || (this.current.url && this.audio.paused)) return 0
    if (!this.current.url) return 0.35 + 0.2 * Math.sin(performance.now() / 110)
    const env = this.envelopes.get(this.current.key)
    const t = this.audio.currentTime
    if (env) return levelAt(env, t)
    return 0.35 + 0.2 * Math.sin(t * 9) * Math.sin(t * 3.7)
  }

  private analyse(clip: QueuedClip): void {
    const { url } = clip
    if (!url || this.envelopes.has(clip.key)) return
    const Offline = (globalThis as { OfflineAudioContext?: typeof OfflineAudioContext }).OfflineAudioContext
    if (!Offline || typeof fetch !== 'function') return
    this.envelopes.set(clip.key, null)
    void (async () => {
      try {
        const res = await fetch(url)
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

  /** The phone's own voice reads the line. Skipped, with a notice, when it has none for the language. */
  private speak(clip: QueuedClip): void {
    const over = (ok: boolean) => {
      if (this.current !== clip) return
      this.hush()
      if (!ok) this.onError?.(clip)
      this.next()
    }
    const synth = window.speechSynthesis
    const base = clip.say?.language.split('-')[0]
    const voices = synth?.getVoices() ?? []
    const voice = voices.find((v) => v.lang.split(/[-_]/)[0] === base)
    if (!synth || !clip.say || (voices.length && !voice)) {
      over(false)
      return
    }
    const line = new SpeechSynthesisUtterance(clip.say.text)
    line.lang = clip.say.language
    if (voice) line.voice = voice
    line.rate = this.rate
    line.onend = () => over(true)
    line.onerror = () => over(false)
    // Some browsers never report the end; don't let that hold up the lines behind it.
    this.speechTimer = setTimeout(() => over(true), 5000 + (clip.say.text.length * 150) / this.rate)
    synth.speak(line)
  }

  private hush(): void {
    if (!this.speechTimer) return
    clearTimeout(this.speechTimer)
    this.speechTimer = null
    window.speechSynthesis.cancel()
  }

  private play(clip: QueuedClip): void {
    if (!clip.url) {
      this.speak(clip)
      return
    }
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
    this.hush()
    this.onChange?.(null)
  }
}
