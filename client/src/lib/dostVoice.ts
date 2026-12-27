/** What Dost can look like. */
export type DostMood = 'idle' | 'listening' | 'thinking' | 'talking' | 'resting'

const HEARD = 0.03 // quieter than this is silence
const HOLD = 420 // ms of silence before the mouth closes for good

/** Turns a jumpy 0 to 1 loudness into a mouth: quick to open, slower to close. */
export function createMouth() {
  let level = 0
  let heardAt = -Infinity
  return {
    step(raw: number, dt: number, now: number): { level: number; talking: boolean } {
      const want = raw > HEARD ? Math.min(1, raw * 2.2) : 0
      if (want) heardAt = now
      level += (want - level) * (1 - Math.exp(-dt / (want > level ? 0.035 : 0.09)))
      if (level < 0.01) level = 0
      return { level, talking: now - heardAt < HOLD }
    },
  }
}

/** The part of the Sarvam SDK's audio interface that plays Dost's voice. */
interface Speaker {
  output?: (audio: Uint8Array, sampleRate?: number) => Promise<void>
  interrupt?: () => void
}

const SLICE = 0.04 // seconds

/**
 * How loud Dost is right now in a hands-free call, 0 to 1. The SDK reports a piece's loudness when it
 * arrives, which can be seconds before it is heard, so this keeps the same queue the SDK plays from.
 */
export function followVoice(speaker: Speaker, clock: () => number = () => performance.now() / 1000): () => number {
  let slices: { until: number; level: number }[] = []
  let end = 0
  const { output, interrupt } = speaker
  if (output) {
    speaker.output = async (audio, sampleRate = 16000) => {
      await output.call(speaker, audio, sampleRate)
      // 16-bit little-endian samples, sometimes with a WAV header in front.
      const riff = audio.length > 44 && audio[0] === 0x52 && audio[1] === 0x49 && audio[2] === 0x46 && audio[3] === 0x46
      const from = riff ? 44 : 0
      const view = new DataView(audio.buffer, audio.byteOffset + from, audio.byteLength - from)
      const count = view.byteLength >> 1
      const step = Math.round(sampleRate * SLICE)
      let at = Math.max(end, clock())
      for (let i = 0; i < count; i += step) {
        const stop = Math.min(count, i + step)
        let sum = 0
        for (let j = i; j < stop; j++) sum += (view.getInt16(j * 2, true) / 32768) ** 2
        at += (stop - i) / sampleRate
        slices.push({ until: at, level: Math.min(1, Math.sqrt(sum / (stop - i)) * 3) })
      }
      end = at
    }
  }
  if (interrupt) {
    speaker.interrupt = () => {
      slices = []
      end = 0
      interrupt.call(speaker)
    }
  }
  return () => {
    const now = clock()
    let gone = 0
    while (gone < slices.length && slices[gone].until <= now) gone++
    if (gone) slices.splice(0, gone)
    return slices[0]?.level ?? 0
  }
}
