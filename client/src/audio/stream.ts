/**
 * Live mode microphone streaming: device-rate float samples to 16 kHz mono
 * PCM16 frames of ~100 ms, ready to send as WebSocket binary frames.
 *
 * The math (StreamDownsampler, PcmFramer, HalfDuplexGate) is pure and unit
 * tested; MicStream wires it to getUserMedia + an AudioWorklet.
 */
import { MicError } from './recorder'
import { TARGET_SAMPLE_RATE, floatTo16, rms } from './wav'

/** 100 ms of 16 kHz audio: 1,600 samples, 3,200 bytes. */
export const FRAME_SAMPLES = 1600

/**
 * Chunk-by-chunk version of `downsample` in wav.ts. Each output sample is the
 * mean of its source window, and windows are placed on absolute positions, so
 * feeding audio in any chunk sizes gives the same samples as one big call.
 */
export class StreamDownsampler {
  private pending = new Float32Array(0)
  private consumed = 0 // absolute input index of pending[0]
  private produced = 0 // output samples made so far
  private readonly ratio: number

  constructor(
    readonly inputRate: number,
    readonly outputRate: number = TARGET_SAMPLE_RATE,
  ) {
    if (!Number.isFinite(inputRate) || inputRate <= 0) throw new RangeError('inputRate must be positive')
    if (!Number.isFinite(outputRate) || outputRate <= 0) throw new RangeError('outputRate must be positive')
    if (outputRate > inputRate) throw new RangeError('upsampling is not supported')
    this.ratio = inputRate / outputRate
  }

  push(input: Float32Array): Float32Array {
    if (this.inputRate === this.outputRate) return input.slice()
    const buf = new Float32Array(this.pending.length + input.length)
    buf.set(this.pending, 0)
    buf.set(input, this.pending.length)
    const available = this.consumed + buf.length
    const out: number[] = []
    for (;;) {
      const start = Math.floor(this.produced * this.ratio)
      const end = Math.max(start + 1, Math.floor((this.produced + 1) * this.ratio))
      if (end > available) break
      let sum = 0
      for (let j = start; j < end; j++) sum += buf[j - this.consumed]
      out.push(sum / (end - start))
      this.produced++
    }
    const keepFrom = Math.min(buf.length, Math.max(0, Math.floor(this.produced * this.ratio) - this.consumed))
    this.pending = buf.slice(keepFrom)
    this.consumed += keepFrom
    return Float32Array.from(out)
  }

  reset(): void {
    this.pending = new Float32Array(0)
    this.consumed = 0
    this.produced = 0
  }
}

/** Collects 16 kHz float samples and hands out fixed-size PCM16 frames (little-endian). */
export class PcmFramer {
  private buf: Int16Array
  private n = 0

  constructor(readonly frameSamples: number = FRAME_SAMPLES) {
    if (!Number.isInteger(frameSamples) || frameSamples <= 0) throw new RangeError('frameSamples must be a positive integer')
    this.buf = new Int16Array(frameSamples)
  }

  /** Returns every frame completed by these samples (often none, sometimes several). */
  push(samples: Float32Array): ArrayBuffer[] {
    const frames: ArrayBuffer[] = []
    for (let i = 0; i < samples.length; i++) {
      this.buf[this.n++] = floatTo16(samples[i])
      if (this.n === this.frameSamples) {
        frames.push(toLittleEndian(this.buf))
        this.n = 0
      }
    }
    return frames
  }

  get buffered(): number {
    return this.n
  }

  reset(): void {
    this.n = 0
  }
}

function toLittleEndian(samples: Int16Array): ArrayBuffer {
  const out = new ArrayBuffer(samples.length * 2)
  const view = new DataView(out)
  for (let i = 0; i < samples.length; i++) view.setInt16(i * 2, samples[i], true)
  return out
}

/** A frame of silence, sent instead of the mic while the other person's voice plays. */
export function silentFrame(frameSamples: number = FRAME_SAMPLES): ArrayBuffer {
  return new ArrayBuffer(frameSamples * 2)
}

/**
 * Half-duplex echo guard. While a translated reply plays on this device (and
 * for a short tail after, for room echo) the mic is muted so Saaras does not
 * transcribe the other person's voice coming out of our own speaker.
 */
export class HalfDuplexGate {
  private playing = false
  private quietSince = Number.NEGATIVE_INFINITY

  constructor(readonly tailMs: number = 350) {}

  setPlaying(playing: boolean, now: number): void {
    if (this.playing && !playing) this.quietSince = now
    this.playing = playing
  }

  canSend(now: number): boolean {
    return !this.playing && now - this.quietSince >= this.tailMs
  }

  get isPlaying(): boolean {
    return this.playing
  }
}

// Posts 1,024-frame blocks (~21 ms at 48 kHz) so frames leave promptly.
const STREAM_WORKLET = `
class SaathStream extends AudioWorkletProcessor {
  constructor() { super(); this.buf = new Float32Array(1024); this.n = 0; }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (ch) {
      for (let i = 0; i < ch.length; i++) {
        this.buf[this.n++] = ch[i];
        if (this.n === this.buf.length) { this.port.postMessage(this.buf.slice(0)); this.n = 0; }
      }
    }
    return true;
  }
}
registerProcessor('saath-stream', SaathStream);
`

export interface MicLike {
  /** Ask for the mic and start capturing. Must be called from a tap on iOS. */
  open(): Promise<void>
  close(): void
  /** One PCM16 16 kHz frame (~100 ms). */
  onFrame: ((frame: ArrayBuffer) => void) | null
  /** 0..1 level of the raw mic, for the orb. */
  onLevel: ((level: number) => void) | null
  /** The microphone was taken away (phone call, headset unplugged). */
  onLost?: (() => void) | null
}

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

/** Always-on mic capture for live mode, producing PCM16 frames. */
export class MicStream implements MicLike {
  private stream: MediaStream | null = null
  private ctx: AudioContext | null = null
  private source: MediaStreamAudioSourceNode | null = null
  private node: AudioWorkletNode | ScriptProcessorNode | null = null
  private sink: GainNode | null = null
  private workletUrl: string | null = null
  private down: StreamDownsampler | null = null
  private framer = new PcmFramer()
  private closed = false

  onFrame: ((frame: ArrayBuffer) => void) | null = null
  onLevel: ((level: number) => void) | null = null
  onLost: (() => void) | null = null

  async open(): Promise<void> {
    if (this.ctx) return
    this.closed = false
    if (!navigator.mediaDevices?.getUserMedia)
      throw new MicError('This browser cannot record audio. Try Chrome, Safari or Firefox over https.', 'unsupported')
    const Ctor = audioContextCtor()
    if (!Ctor) throw new MicError('This browser has no Web Audio support.', 'unsupported')

    // Create and resume the context first, while we are still inside the tap (iOS).
    const ctx = new Ctor()
    this.ctx = ctx
    if (ctx.state === 'suspended') await ctx.resume().catch(() => undefined)

    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      })
    } catch (err) {
      this.close()
      throw toMicError(err)
    }
    if (this.closed) {
      this.close()
      return
    }
    for (const track of this.stream.getAudioTracks())
      track.onended = () => {
        if (!this.closed) this.onLost?.()
      }

    this.down = new StreamDownsampler(ctx.sampleRate, TARGET_SAMPLE_RATE)
    this.framer.reset()
    this.source = ctx.createMediaStreamSource(this.stream)
    this.sink = ctx.createGain()
    this.sink.gain.value = 0
    this.sink.connect(ctx.destination)

    const onSamples = (samples: Float32Array) => {
      if (this.closed || !this.down) return
      this.onLevel?.(Math.min(1, rms(samples) * 4))
      for (const frame of this.framer.push(this.down.push(samples))) this.onFrame?.(frame)
    }

    if (ctx.audioWorklet && typeof AudioWorkletNode !== 'undefined') {
      try {
        this.workletUrl = URL.createObjectURL(new Blob([STREAM_WORKLET], { type: 'application/javascript' }))
        await ctx.audioWorklet.addModule(this.workletUrl)
        const node = new AudioWorkletNode(ctx, 'saath-stream', { numberOfInputs: 1, numberOfOutputs: 1, channelCount: 1 })
        node.port.onmessage = (e: MessageEvent<Float32Array>) => onSamples(e.data)
        this.node = node
      } catch {
        this.node = null
      }
    }
    // Closed or lost while the worklet was loading.
    if (this.closed) return
    if (!this.node) {
      const proc = ctx.createScriptProcessor(2048, 1, 1)
      proc.onaudioprocess = (e) => onSamples(new Float32Array(e.inputBuffer.getChannelData(0)))
      this.node = proc
    }
    this.source.connect(this.node)
    this.node.connect(this.sink)
  }

  close(): void {
    this.closed = true
    try {
      this.source?.disconnect()
      this.node?.disconnect()
      this.sink?.disconnect()
    } catch {
      /* already disconnected */
    }
    if (typeof AudioWorkletNode !== 'undefined' && this.node instanceof AudioWorkletNode) this.node.port.onmessage = null
    this.stream?.getTracks().forEach((t) => t.stop())
    void this.ctx?.close().catch(() => undefined)
    if (this.workletUrl) URL.revokeObjectURL(this.workletUrl)
    this.onLevel?.(0)
    this.stream = null
    this.ctx = null
    this.source = null
    this.node = null
    this.sink = null
    this.workletUrl = null
    this.down = null
    this.framer.reset()
  }
}
