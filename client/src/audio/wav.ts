/**
 * Pure helpers for turning browser microphone samples into the WAV the backend
 * expects: 16 kHz, mono, 16-bit little-endian PCM with a 44-byte RIFF header.
 * No DOM or Web Audio here, so everything is unit tested.
 */

export const TARGET_SAMPLE_RATE = 16000
export const WAV_HEADER_BYTES = 44

/** Join recorded chunks into one buffer. */
export function concatFloat32(chunks: readonly Float32Array[]): Float32Array {
  let total = 0
  for (const c of chunks) total += c.length
  const out = new Float32Array(total)
  let offset = 0
  for (const c of chunks) {
    out.set(c, offset)
    offset += c.length
  }
  return out
}

/**
 * Downsample by averaging each output sample's source window. Averaging acts
 * as a cheap low-pass filter, which keeps speech clean when going from
 * 44.1/48 kHz down to 16 kHz. Works for non-integer ratios.
 */
export function downsample(
  input: Float32Array,
  inputRate: number,
  outputRate: number = TARGET_SAMPLE_RATE,
): Float32Array {
  if (!Number.isFinite(inputRate) || inputRate <= 0) throw new RangeError('inputRate must be positive')
  if (!Number.isFinite(outputRate) || outputRate <= 0) throw new RangeError('outputRate must be positive')
  if (outputRate > inputRate) throw new RangeError('upsampling is not supported')
  if (outputRate === inputRate) return input.slice()

  const ratio = inputRate / outputRate
  const outLength = Math.floor(input.length / ratio)
  const out = new Float32Array(outLength)
  for (let i = 0; i < outLength; i++) {
    const start = Math.floor(i * ratio)
    const end = Math.max(start + 1, Math.min(Math.floor((i + 1) * ratio), input.length))
    let sum = 0
    for (let j = start; j < end; j++) sum += input[j]
    out[i] = sum / (end - start)
  }
  return out
}

/** Float [-1, 1] to signed 16-bit, clamped. */
export function floatTo16(sample: number): number {
  const s = Math.max(-1, Math.min(1, Number.isNaN(sample) ? 0 : sample))
  return s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff)
}

function writeAscii(view: DataView, offset: number, text: string): void {
  for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i))
}

/** Encode mono float samples as a 16-bit PCM WAV file. */
export function encodeWav(samples: Float32Array, sampleRate: number = TARGET_SAMPLE_RATE): ArrayBuffer {
  const channels = 1
  const bytesPerSample = 2
  const dataBytes = samples.length * bytesPerSample
  const buffer = new ArrayBuffer(WAV_HEADER_BYTES + dataBytes)
  const view = new DataView(buffer)

  writeAscii(view, 0, 'RIFF')
  view.setUint32(4, 36 + dataBytes, true)
  writeAscii(view, 8, 'WAVE')
  writeAscii(view, 12, 'fmt ')
  view.setUint32(16, 16, true) // fmt chunk size
  view.setUint16(20, 1, true) // PCM
  view.setUint16(22, channels, true)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * channels * bytesPerSample, true) // byte rate
  view.setUint16(32, channels * bytesPerSample, true) // block align
  view.setUint16(34, 8 * bytesPerSample, true) // bits per sample
  writeAscii(view, 36, 'data')
  view.setUint32(40, dataBytes, true)

  let offset = WAV_HEADER_BYTES
  for (let i = 0; i < samples.length; i++, offset += 2) view.setInt16(offset, floatTo16(samples[i]), true)
  return buffer
}

/** Seconds of audio in a buffer of samples. */
export function durationSeconds(sampleCount: number, sampleRate: number): number {
  return sampleRate > 0 ? sampleCount / sampleRate : 0
}

/** Root-mean-square level, 0..1. Used for the live mic meter. */
export function rms(samples: Float32Array): number {
  if (samples.length === 0) return 0
  let sum = 0
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i]
  return Math.sqrt(sum / samples.length)
}

/** Full pipeline: recorded chunks at device rate to a 16 kHz WAV. */
export function chunksToWav(
  chunks: readonly Float32Array[],
  inputRate: number,
): { wav: ArrayBuffer; seconds: number } {
  const joined = concatFloat32(chunks)
  const pcm = downsample(joined, inputRate, TARGET_SAMPLE_RATE)
  return { wav: encodeWav(pcm, TARGET_SAMPLE_RATE), seconds: durationSeconds(pcm.length, TARGET_SAMPLE_RATE) }
}
