// @vitest-environment jsdom
import '../test/failOnConsole'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Recorder } from './recorder'

const node = () => ({ connect: vi.fn(), disconnect: vi.fn(), gain: { value: 1 } })

class FakeCtx {
  static made = 0
  state = 'running'
  sampleRate = 48000
  destination = {}
  constructor() {
    FakeCtx.made += 1
  }
  createMediaStreamSource = vi.fn(() => node())
  createGain = vi.fn(() => node())
  createScriptProcessor = vi.fn(() => ({ ...node(), onaudioprocess: null }))
  close = vi.fn(async () => undefined)
  resume = vi.fn(async () => undefined)
}

let stop: ReturnType<typeof vi.fn>
let grant: (() => void) | null
let getUserMedia: ReturnType<typeof vi.fn>

beforeEach(() => {
  FakeCtx.made = 0
  stop = vi.fn()
  grant = null
  getUserMedia = vi.fn(
    () =>
      new Promise((resolve) => {
        grant = () => resolve({ getTracks: () => [{ stop }] })
      }),
  )
  Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia }, configurable: true })
  vi.stubGlobal('AudioContext', FakeCtx)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

it('lets the microphone go when closed while the browser is still asking', async () => {
  const rec = new Recorder()
  const opening = rec.open()
  rec.close() // the person left the screen during the permission prompt
  grant!()
  await opening
  expect(stop).toHaveBeenCalledTimes(1)
  expect(rec.isOpen).toBe(false)
  expect(FakeCtx.made).toBe(0)
})

it('asks for the microphone once when opened twice at the same time', async () => {
  const rec = new Recorder()
  const a = rec.open()
  const b = rec.open()
  grant!()
  await Promise.all([a, b])
  expect(getUserMedia).toHaveBeenCalledTimes(1)
  expect(rec.isOpen).toBe(true)
  rec.close()
  expect(stop).toHaveBeenCalledTimes(1)
})

it('closes and says so when the microphone is taken away', async () => {
  const track = { stop: vi.fn(), onended: null as (() => void) | null }
  getUserMedia.mockResolvedValue({ getTracks: () => [track] })
  const rec = new Recorder()
  rec.onLost = vi.fn()
  await rec.open()
  track.onended!()
  expect(rec.onLost).toHaveBeenCalledTimes(1)
  expect(rec.isOpen).toBe(false)
})

it('returns the recording on a browser without AudioWorkletNode', async () => {
  let proc!: { onaudioprocess: (e: unknown) => void }
  class OldCtx extends FakeCtx {
    createScriptProcessor = vi.fn(() => (proc = { ...node(), onaudioprocess: () => undefined }) as never)
  }
  vi.stubGlobal('AudioContext', OldCtx)
  getUserMedia.mockResolvedValue({ getTracks: () => [{ stop }] })
  const rec = new Recorder()
  await rec.open()
  rec.start()
  proc.onaudioprocess({ inputBuffer: { getChannelData: () => new Float32Array(48000).fill(0.2) } })
  expect(typeof AudioWorkletNode).toBe('undefined')
  expect(rec.stop()).not.toBeNull()
  rec.close()
})

it("stops as soon as the audio thread has handed over its last samples", async () => {
  class Worklet {
    port = {
      onmessage: null as ((e: { data: unknown }) => void) | null,
      postMessage: () => {
        this.port.onmessage!({ data: new Float32Array(4800).fill(0.2) })
        this.port.onmessage!({ data: 'flushed' })
      },
    }
    connect = vi.fn()
    disconnect = vi.fn()
  }
  vi.stubGlobal('AudioWorkletNode', Worklet)
  vi.stubGlobal('AudioContext', class extends FakeCtx { audioWorklet = { addModule: async () => undefined } })
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:x', revokeObjectURL: () => undefined }))
  getUserMedia.mockResolvedValue({ getTracks: () => [{ stop }] })
  const rec = new Recorder()
  await rec.start()
  vi.useFakeTimers() // a wait on the clock would hang here
  expect((await rec.stop())?.seconds).toBeCloseTo(0.1)
  vi.useRealTimers()
  rec.close()
})
