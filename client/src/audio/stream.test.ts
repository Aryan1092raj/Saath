import '../test/failOnConsole'
import { describe, expect, it, vi } from 'vitest'
import { FRAME_SAMPLES, HalfDuplexGate, MicStream, PcmFramer, StreamDownsampler, silentFrame } from './stream'
import { downsample, floatTo16 } from './wav'

function signal(n: number): Float32Array {
  const out = new Float32Array(n)
  for (let i = 0; i < n; i++) out[i] = Math.sin(i / 7) * 0.6 + Math.sin(i / 31) * 0.3
  return out
}

function feedInChunks(down: StreamDownsampler, input: Float32Array, sizes: number[]): Float32Array {
  const parts: number[] = []
  let at = 0
  let k = 0
  while (at < input.length) {
    const size = sizes[k++ % sizes.length]
    parts.push(...down.push(input.subarray(at, at + size)))
    at += size
  }
  return Float32Array.from(parts)
}

describe('MicStream', () => {
  it('says when the microphone is taken away, but not after a deliberate close', async () => {
    const node = () => ({ connect: vi.fn(), disconnect: vi.fn(), gain: { value: 1 } })
    class FakeCtx {
      state = 'running'
      sampleRate = 48000
      createMediaStreamSource = node
      createGain = node
      createScriptProcessor = node
      close = async () => undefined
    }
    const track = { stop: vi.fn(), onended: null as (() => void) | null }
    vi.stubGlobal('window', { AudioContext: FakeCtx })
    vi.stubGlobal('navigator', {
      mediaDevices: { getUserMedia: async () => ({ getTracks: () => [track], getAudioTracks: () => [track] }) },
    })
    const mic = new MicStream()
    mic.onLost = vi.fn()
    await mic.open()
    track.onended?.()
    expect(mic.onLost).toHaveBeenCalledTimes(1)
    mic.close()
    track.onended?.()
    expect(mic.onLost).toHaveBeenCalledTimes(1)
    vi.unstubAllGlobals()
  })
})

describe('StreamDownsampler', () => {
  it.each([48000, 44100, 22050, 16000])('matches one-shot downsample from %i Hz in any chunk sizes', (rate) => {
    const input = signal(rate) // one second
    const whole = downsample(input, rate, 16000)
    const streamed = feedInChunks(new StreamDownsampler(rate), input, [128, 1000, 7, 4096, 333])
    expect(streamed.length).toBe(whole.length)
    for (let i = 0; i < whole.length; i++) expect(streamed[i]).toBeCloseTo(whole[i], 6)
  })

  it('gives 16,000 samples a second from 48 kHz and keeps the remainder', () => {
    const down = new StreamDownsampler(48000)
    expect(down.push(new Float32Array(1024)).length).toBe(341) // 1024 / 3 = 341.33
    expect(down.push(new Float32Array(2)).length).toBe(1) // the leftover sample completes one
  })

  it('rejects bad rates', () => {
    expect(() => new StreamDownsampler(8000, 16000)).toThrow(RangeError)
    expect(() => new StreamDownsampler(0)).toThrow(RangeError)
  })
})

describe('PcmFramer', () => {
  it('emits 100 ms PCM16 frames and carries the rest over', () => {
    const framer = new PcmFramer()
    expect(FRAME_SAMPLES).toBe(1600)
    expect(framer.push(new Float32Array(1000).fill(0.5))).toHaveLength(0)
    expect(framer.buffered).toBe(1000)
    const frames = framer.push(new Float32Array(2700).fill(-0.25))
    expect(frames).toHaveLength(2)
    expect(framer.buffered).toBe(500)
    expect(frames[0].byteLength).toBe(3200)
    const view = new DataView(frames[0])
    expect(view.getInt16(0, true)).toBe(floatTo16(0.5))
    expect(view.getInt16(999 * 2, true)).toBe(floatTo16(0.5))
    expect(view.getInt16(1000 * 2, true)).toBe(floatTo16(-0.25))
  })

  it('clamps and writes little-endian', () => {
    const framer = new PcmFramer(2)
    const [frame] = framer.push(Float32Array.from([2, -2]))
    expect(Array.from(new Uint8Array(frame))).toEqual([0xff, 0x7f, 0x00, 0x80])
  })

  it('silent frames are zeros of the same size', () => {
    const f = new Uint8Array(silentFrame())
    expect(f.length).toBe(3200)
    expect(f.every((b) => b === 0)).toBe(true)
  })
})

describe('HalfDuplexGate', () => {
  it('mutes while playing and for a short tail after', () => {
    const gate = new HalfDuplexGate(300)
    expect(gate.canSend(0)).toBe(true)
    gate.setPlaying(true, 1000)
    expect(gate.canSend(1500)).toBe(false)
    gate.setPlaying(false, 2000)
    expect(gate.canSend(2100)).toBe(false)
    expect(gate.canSend(2300)).toBe(true)
  })

  it('stays open when nothing ever played', () => {
    const gate = new HalfDuplexGate()
    gate.setPlaying(false, 10)
    expect(gate.canSend(11)).toBe(true)
  })
})
