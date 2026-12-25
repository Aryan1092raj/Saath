// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const started = vi.fn()

/** Locked until a tap, like a phone browser's audio. */
class LockedContext extends EventTarget {
  static tapped = false
  state = 'suspended'
  currentTime = 0
  destination = {}
  async resume() {
    if (!LockedContext.tapped) return
    this.state = 'running'
    this.dispatchEvent(new Event('statechange'))
  }
  createOscillator() {
    const node = { frequency: { value: 0 }, connect: (n: unknown) => n, start: started, stop: () => undefined }
    return node
  }
  createGain() {
    return { gain: { setValueAtTime: () => undefined, exponentialRampToValueAtTime: () => undefined }, connect: (n: unknown) => n }
  }
}

beforeEach(() => {
  vi.resetModules()
  vi.useFakeTimers()
  vi.stubGlobal('AudioContext', LockedContext)
  LockedContext.tapped = false
  started.mockClear()
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('stays quiet while audio is locked, then rings once on the first tap', async () => {
  const { armRingtone, startRingtone, RING_EVERY_MS } = await import('./ringtone')
  const disarm = armRingtone()
  const stop = startRingtone()
  vi.advanceTimersByTime(RING_EVERY_MS * 3)
  expect(started).not.toHaveBeenCalled()

  LockedContext.tapped = true
  window.dispatchEvent(new Event('pointerdown'))
  expect(started).toHaveBeenCalledTimes(2) // one ding-dong is two notes

  stop()
  vi.advanceTimersByTime(RING_EVERY_MS * 3)
  expect(started).toHaveBeenCalledTimes(2)
  disarm()
})
