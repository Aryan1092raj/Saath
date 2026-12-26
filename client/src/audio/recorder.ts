import { chunksToWav, rms } from './wav'

/** Hard cap from the speech-to-text API is 30 s; stop a little early. */
export const MAX_TURN_SECONDS = 29.5
/** Anything shorter is almost always an accidental tap. */
export const MIN_TURN_SECONDS = 0.4

export interface Recording {
  blob: Blob
  seconds: number
}

export class MicError extends Error {
  constructor(
    message: string,
    readonly kind: 'denied' | 'unsupported' | 'missing' | 'other',
  ) {
    super(message)
    this.name = 'MicError'
  }
}

// Batches 128-frame render quanta into ~4096-frame posts to keep message traffic low.
const WORKLET_SOURCE = `
class SaathCapture extends AudioWorkletProcessor {
  constructor() { super(); this.buf = new Float32Array(4096); this.n = 0; this.port.onmessage = (e) => { if (e.data === 'flush') { this.flush(); this.port.postMessage('flushed'); } }; }
  flush() { if (this.n > 0) { this.port.postMessage(this.buf.slice(0, this.n)); this.n = 0; } }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (ch) {
      for (let i = 0; i < ch.length; i++) { this.buf[this.n++] = ch[i]; if (this.n === this.buf.length) this.flush(); }
    }
    return true;
  }
}
registerProcessor('saath-capture', SaathCapture);
`

type Ctx = AudioContext

function audioContextCtor(): typeof AudioContext | undefined {
  const w = window as unknown as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext }
  return w.AudioContext ?? w.webkitAudioContext
}

function toMicError(err: unknown): MicError {
  const name = (err as { name?: string })?.name ?? ''
  if (name === 'NotAllowedError' || name === 'SecurityError')
    return new MicError('Microphone permission was blocked. Allow it in your browser settings and try again.', 'denied')
  if (name === 'NotFoundError' || name === 'OverconstrainedError')
    return new MicError('No microphone found on this device.', 'missing')
  return new MicError('Could not start the microphone.', 'other')
}

/**
 * Microphone capture at the device rate, encoded to 16 kHz mono WAV on stop.
 * Open once (asks permission), then start/stop for each turn, close when done.
 */
export class Recorder {
  private stream: MediaStream | null = null
  private ctx: Ctx | null = null
  private source: MediaStreamAudioSourceNode | null = null
  private node: AudioWorkletNode | ScriptProcessorNode | null = null
  private sink: GainNode | null = null
  private chunks: Float32Array[] = []
  private recording = false
  private workletUrl: string | null = null
  private onFlushed: (() => void) | null = null
  // One open at a time; close() bumps the generation so an open still waiting on the
  // permission prompt lets the microphone go again instead of keeping it on.
  private opening: Promise<void> | null = null
  private generation = 0

  /** Called with a 0..1 level while recording. */
  onLevel: ((level: number) => void) | null = null

  /** The microphone was taken away (permission revoked, headset unplugged). `open()` asks again. */
  onLost: (() => void) | null = null

  get isOpen(): boolean {
    return this.ctx !== null
  }

  get isRecording(): boolean {
    return this.recording
  }

  async open(): Promise<void> {
    if (this.ctx) return
    if (!this.opening) {
      this.opening = this.openNow().finally(() => {
        this.opening = null
      })
    }
    return this.opening
  }

  private async openNow(): Promise<void> {
    const gen = this.generation
    if (!navigator.mediaDevices?.getUserMedia)
      throw new MicError('This browser cannot record audio. Try Chrome, Safari or Firefox over https.', 'unsupported')
    const Ctor = audioContextCtor()
    if (!Ctor) throw new MicError('This browser has no Web Audio support.', 'unsupported')

    let stream: MediaStream
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      })
    } catch (err) {
      throw toMicError(err)
    }
    if (gen !== this.generation) {
      // closed while the browser was asking: don't keep the microphone
      stream.getTracks().forEach((t) => t.stop())
      return
    }
    this.stream = stream
    for (const track of stream.getTracks())
      track.onended = () => {
        this.close()
        this.onLost?.()
      }

    const ctx = new Ctor()
    this.ctx = ctx
    this.source = ctx.createMediaStreamSource(this.stream)
    this.sink = ctx.createGain()
    this.sink.gain.value = 0
    this.sink.connect(ctx.destination)

    const onSamples = (samples: Float32Array) => {
      if (!this.recording) return
      this.chunks.push(samples)
      this.onLevel?.(Math.min(1, rms(samples) * 4))
    }

    if (ctx.audioWorklet && typeof AudioWorkletNode !== 'undefined') {
      try {
        this.workletUrl = URL.createObjectURL(new Blob([WORKLET_SOURCE], { type: 'application/javascript' }))
        await ctx.audioWorklet.addModule(this.workletUrl)
        const node = new AudioWorkletNode(ctx, 'saath-capture', { numberOfInputs: 1, numberOfOutputs: 1, channelCount: 1 })
        node.port.onmessage = (e: MessageEvent<Float32Array | 'flushed'>) => {
          if (e.data === 'flushed') this.onFlushed?.()
          else onSamples(e.data)
        }
        this.node = node
      } catch {
        this.node = null
      }
      if (gen !== this.generation) return // close() already let everything go
    }
    if (!this.node) {
      // Older Safari and some webviews: ScriptProcessor fallback.
      const proc = ctx.createScriptProcessor(4096, 1, 1)
      proc.onaudioprocess = (e) => onSamples(new Float32Array(e.inputBuffer.getChannelData(0)))
      this.node = proc
    }
    this.source.connect(this.node)
    this.node.connect(this.sink)
  }

  async start(): Promise<void> {
    await this.open()
    if (!this.ctx) return // closed while opening
    if (this.ctx.state === 'suspended') await this.ctx.resume()
    this.chunks = []
    this.recording = true
  }

  /** Stops and returns the WAV, or null if nothing was captured. */
  async stop(): Promise<Recording | null> {
    if (!this.recording || !this.ctx) return null
    // Let the worklet hand over its partial buffer before we stop collecting.
    if (typeof AudioWorkletNode !== 'undefined' && this.node instanceof AudioWorkletNode) {
      const port = this.node.port
      await new Promise<void>((done) => {
        this.onFlushed = done
        setTimeout(done, 200) // in case the audio thread never answers
        port.postMessage('flush')
      })
      this.onFlushed = null
    }
    this.recording = false
    this.onLevel?.(0)
    const chunks = this.chunks
    this.chunks = []
    if (chunks.length === 0) return null
    const { wav, seconds } = chunksToWav(chunks, this.ctx.sampleRate)
    return { blob: new Blob([wav], { type: 'audio/wav' }), seconds }
  }

  /** Throw away the current take without encoding. */
  cancel(): void {
    this.recording = false
    this.chunks = []
    this.onLevel?.(0)
  }

  close(): void {
    this.generation += 1
    this.cancel()
    try {
      this.source?.disconnect()
      this.node?.disconnect()
      this.sink?.disconnect()
    } catch {
      /* already disconnected */
    }
    this.stream?.getTracks().forEach((t) => t.stop())
    void this.ctx?.close().catch(() => undefined)
    if (this.workletUrl) URL.revokeObjectURL(this.workletUrl)
    this.stream = null
    this.ctx = null
    this.source = null
    this.node = null
    this.sink = null
    this.workletUrl = null
  }
}
