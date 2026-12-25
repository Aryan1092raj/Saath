import '../test/failOnConsole'
import { describe, expect, it } from 'vitest'
import {
  TARGET_SAMPLE_RATE,
  WAV_HEADER_BYTES,
  chunksToWav,
  concatFloat32,
  downsample,
  durationSeconds,
  encodeWav,
  floatTo16,
  rms,
} from './wav'

const ascii = (view: DataView, offset: number, len: number) =>
  String.fromCharCode(...Array.from({ length: len }, (_, i) => view.getUint8(offset + i)))

describe('encodeWav', () => {
  it('writes a valid 16 kHz mono 16-bit RIFF header', () => {
    const samples = new Float32Array(1600)
    const view = new DataView(encodeWav(samples, 16000))
    expect(ascii(view, 0, 4)).toBe('RIFF')
    expect(ascii(view, 8, 4)).toBe('WAVE')
    expect(ascii(view, 12, 4)).toBe('fmt ')
    expect(view.getUint32(16, true)).toBe(16)
    expect(view.getUint16(20, true)).toBe(1) // PCM
    expect(view.getUint16(22, true)).toBe(1) // mono
    expect(view.getUint32(24, true)).toBe(16000)
    expect(view.getUint32(28, true)).toBe(32000) // byte rate
    expect(view.getUint16(32, true)).toBe(2) // block align
    expect(view.getUint16(34, true)).toBe(16) // bits
    expect(ascii(view, 36, 4)).toBe('data')
    expect(view.getUint32(40, true)).toBe(3200)
    expect(view.getUint32(4, true)).toBe(36 + 3200)
  })

  it('has total length of header plus two bytes per sample', () => {
    for (const n of [0, 1, 7, 16000]) {
      expect(encodeWav(new Float32Array(n)).byteLength).toBe(WAV_HEADER_BYTES + n * 2)
    }
  })

  it('stores samples as little-endian int16 and clamps', () => {
    const view = new DataView(encodeWav(new Float32Array([0, 1, -1, 2, -2, 0.5])))
    const at = (i: number) => view.getInt16(WAV_HEADER_BYTES + i * 2, true)
    expect(at(0)).toBe(0)
    expect(at(1)).toBe(32767)
    expect(at(2)).toBe(-32768)
    expect(at(3)).toBe(32767)
    expect(at(4)).toBe(-32768)
    expect(at(5)).toBe(Math.round(0.5 * 0x7fff))
  })
})

describe('floatTo16', () => {
  it('maps NaN to silence', () => {
    expect(floatTo16(Number.NaN)).toBe(0)
  })
})

describe('downsample', () => {
  it('reduces 48 kHz to 16 kHz by a factor of three', () => {
    const out = downsample(new Float32Array(48000), 48000, 16000)
    expect(out.length).toBe(16000)
  })

  it('handles the non-integer 44.1 kHz ratio', () => {
    const out = downsample(new Float32Array(44100 * 2), 44100, 16000)
    expect(out.length).toBe(32000)
  })

  it('averages each window', () => {
    const input = new Float32Array([0, 0.3, 0.6, 1, 1, 1])
    const out = downsample(input, 48000, 16000)
    expect(out.length).toBe(2)
    expect(out[0]).toBeCloseTo(0.3, 5)
    expect(out[1]).toBeCloseTo(1, 5)
  })

  it('returns a copy when rates match', () => {
    const input = new Float32Array([0.1, 0.2])
    const out = downsample(input, 16000, 16000)
    expect(Array.from(out)).toEqual(Array.from(input))
    expect(out).not.toBe(input)
  })

  it('rejects upsampling and bad rates', () => {
    expect(() => downsample(new Float32Array(10), 8000, 16000)).toThrow(RangeError)
    expect(() => downsample(new Float32Array(10), 0, 16000)).toThrow(RangeError)
  })

  it('keeps a constant signal constant', () => {
    const out = downsample(new Float32Array(4410).fill(0.25), 44100, 16000)
    expect(out.every((v) => Math.abs(v - 0.25) < 1e-6)).toBe(true)
  })
})

describe('helpers', () => {
  it('concatenates chunks in order', () => {
    const out = concatFloat32([new Float32Array([1, 2]), new Float32Array([]), new Float32Array([3])])
    expect(Array.from(out)).toEqual([1, 2, 3])
  })

  it('computes duration and rms', () => {
    expect(durationSeconds(32000, 16000)).toBe(2)
    expect(durationSeconds(10, 0)).toBe(0)
    expect(rms(new Float32Array([]))).toBe(0)
    expect(rms(new Float32Array([0.5, -0.5]))).toBeCloseTo(0.5, 6)
  })

  it('turns 48 kHz chunks into a 16 kHz wav of the right duration', () => {
    const chunk = new Float32Array(4800) // 0.1 s at 48 kHz
    const { wav, seconds } = chunksToWav(Array.from({ length: 10 }, () => chunk), 48000)
    expect(seconds).toBeCloseTo(1, 6)
    expect(wav.byteLength).toBe(WAV_HEADER_BYTES + TARGET_SAMPLE_RATE * 2)
    expect(new DataView(wav).getUint32(24, true)).toBe(16000)
  })
})
