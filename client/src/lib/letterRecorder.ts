/**
 * Records a voice letter of up to five minutes as a row of WAV clips, each under
 * Dictate's 30 s clip limit. It reuses the call Recorder: every ~28 s it stops the
 * take (which encodes 16 kHz mono WAV) and starts the next one straight away.
 */
import { Recorder, type Recording } from '../audio/recorder'
import { LETTER_CHUNK_SECONDS, LETTER_MAX_SECONDS } from './careApi'

/** The parts of Recorder a letter needs (a stand-in can be passed in tests). */
export interface TakeRecorder {
  start(): Promise<void>
  stop(): Promise<Recording | null>
  cancel(): void
  close(): void
  onLevel: ((level: number) => void) | null
}

export interface LetterTake {
  parts: Blob[]
  seconds: number
}

export class LetterRecorder {
  private parts: Recording[] = []
  private partStart = 0
  private running = false
  private cutting: Promise<void> | null = null
  private timer: ReturnType<typeof setInterval> | null = null

  /** Seconds recorded so far, about four times a second. */
  onTick: ((seconds: number) => void) | null = null
  /** Called once when the five-minute limit stops the recording. */
  onLimit: ((take: LetterTake) => void) | null = null

  constructor(
    private readonly rec: TakeRecorder = new Recorder(),
    private readonly now: () => number = () => performance.now(),
    readonly chunkSeconds = LETTER_CHUNK_SECONDS,
    readonly maxSeconds = LETTER_MAX_SECONDS,
  ) {}

  set onLevel(fn: ((level: number) => void) | null) {
    this.rec.onLevel = fn
  }

  get isRecording(): boolean {
    return this.running
  }

  /** Seconds in finished parts plus the part being recorded. */
  elapsed(): number {
    const done = this.parts.reduce((s, p) => s + p.seconds, 0)
    return done + (this.running ? (this.now() - this.partStart) / 1000 : 0)
  }

  async start(): Promise<void> {
    if (this.running) return
    this.parts = []
    await this.rec.start()
    this.partStart = this.now()
    this.running = true
    this.timer = setInterval(() => void this.tick(), 250)
  }

  /** One timer step: report progress, cut a part at the clip limit, stop at five minutes. */
  async tick(): Promise<void> {
    if (!this.running || this.cutting) return
    const total = this.elapsed()
    this.onTick?.(Math.min(total, this.maxSeconds))
    if (total >= this.maxSeconds) {
      const take = await this.stop()
      if (take) this.onLimit?.(take)
      return
    }
    if ((this.now() - this.partStart) / 1000 >= this.chunkSeconds) {
      this.cutting = this.cut()
      await this.cutting
      this.cutting = null
    }
  }

  private async cut(): Promise<void> {
    const part = await this.rec.stop()
    if (part) this.parts.push(part)
    if (!this.running) return
    await this.rec.start()
    this.partStart = this.now()
  }

  /** Stop and hand back every part. Null when nothing was recorded. */
  async stop(): Promise<LetterTake | null> {
    if (!this.running) return null
    if (this.cutting) await this.cutting
    this.running = false
    this.clearTimer()
    const last = await this.rec.stop()
    if (last) this.parts.push(last)
    const parts = this.parts
    this.parts = []
    if (parts.length === 0) return null
    return { parts: parts.map((p) => p.blob), seconds: parts.reduce((s, p) => s + p.seconds, 0) }
  }

  cancel(): void {
    this.running = false
    this.clearTimer()
    this.parts = []
    this.rec.cancel()
  }

  close(): void {
    this.cancel()
    this.rec.close()
  }

  private clearTimer() {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }
}

/** "2:05" from 125 seconds. */
export function clock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}
