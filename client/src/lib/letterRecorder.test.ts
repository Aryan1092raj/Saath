import '../test/failOnConsole'
import { describe, expect, it, vi } from 'vitest'
import type { Recording } from '../audio/recorder'
import { clock, LetterRecorder, type TakeRecorder } from './letterRecorder'

/** A stand-in for the microphone: each take lasts as long as the fake clock says. */
function fakeRecorder(now: () => number) {
  let started = 0
  const rec: TakeRecorder & { starts: number } = {
    starts: 0,
    onLevel: null,
    async start() {
      started = now()
      rec.starts += 1
    },
    async stop(): Promise<Recording | null> {
      const seconds = (now() - started) / 1000
      return seconds > 0 ? { blob: new Blob([`take${rec.starts}`], { type: 'audio/wav' }), seconds } : null
    },
    cancel: vi.fn(),
    close: vi.fn(),
  }
  return rec
}

describe('LetterRecorder', () => {
  it('cuts a new part at the clip limit and returns every part', async () => {
    let t = 0
    const now = () => t
    const rec = fakeRecorder(now)
    const lr = new LetterRecorder(rec, now, 28, 300)
    const ticks: number[] = []
    lr.onTick = (s) => ticks.push(s)
    await lr.start()
    t = 10_000
    await lr.tick()
    expect(rec.starts).toBe(1)
    t = 28_000
    await lr.tick()
    expect(rec.starts).toBe(2) // cut at 28 s, next take started
    t = 40_000
    const take = await lr.stop()
    expect(take?.parts).toHaveLength(2)
    expect(take?.seconds).toBeCloseTo(40)
    expect(ticks[0]).toBeCloseTo(10)
    expect(lr.isRecording).toBe(false)
    lr.close()
  })

  it('stops by itself at five minutes', async () => {
    let t = 0
    const now = () => t
    const lr = new LetterRecorder(fakeRecorder(now), now, 28, 60)
    const onLimit = vi.fn()
    lr.onLimit = onLimit
    await lr.start()
    for (let s = 1; s <= 61; s++) {
      t = s * 1000
      await lr.tick()
    }
    expect(onLimit).toHaveBeenCalledTimes(1)
    const take = onLimit.mock.calls[0][0]
    expect(take.parts.length).toBe(3) // 28 + 28 + 4
    expect(take.seconds).toBeCloseTo(60)
    lr.close()
  })

  it('cancel throws the take away', async () => {
    let t = 0
    const rec = fakeRecorder(() => t)
    const lr = new LetterRecorder(rec, () => t)
    await lr.start()
    t = 5000
    lr.cancel()
    expect(await lr.stop()).toBeNull()
    expect(rec.cancel).toHaveBeenCalled()
  })

  it('formats a clock', () => {
    expect(clock(0)).toBe('0:00')
    expect(clock(125.7)).toBe('2:05')
    expect(clock(300)).toBe('5:00')
  })
})
