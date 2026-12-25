import '../test/failOnConsole'
import { describe, expect, it, vi } from 'vitest'
import { MAX_DT, createFrameLoop } from './frameLoop'

function fakeRaf() {
  let next = 1
  const queue = new Map<number, FrameRequestCallback>()
  return {
    raf: (cb: FrameRequestCallback) => {
      const id = next++
      queue.set(id, cb)
      return id
    },
    caf: (id: number) => void queue.delete(id),
    /** Runs the pending frame at time `t` (ms). */
    frame(t: number) {
      const [id, cb] = [...queue.entries()][0] ?? []
      if (!id || !cb) return false
      queue.delete(id)
      cb(t)
      return true
    },
    get pending() {
      return queue.size
    },
  }
}

function fakeDoc() {
  const listeners = new Set<() => void>()
  return {
    hidden: false,
    addEventListener: (_: string, cb: () => void) => void listeners.add(cb),
    removeEventListener: (_: string, cb: () => void) => void listeners.delete(cb),
    fire() {
      listeners.forEach((l) => l())
    },
    get count() {
      return listeners.size
    },
  }
}

describe('createFrameLoop', () => {
  it('starts with the first task and stops when the last one is done', () => {
    const r = fakeRaf()
    const loop = createFrameLoop({ ...r, doc: null })
    expect(loop.running).toBe(false)
    let n = 0
    const task = () => ++n < 3
    loop.add(task)
    expect(loop.running).toBe(true)
    r.frame(16)
    r.frame(32)
    r.frame(48)
    expect(n).toBe(3)
    expect(loop.size).toBe(0)
    expect(loop.running).toBe(false)
    expect(r.pending).toBe(0)
  })

  it('runs a task added twice only once a frame', () => {
    const r = fakeRaf()
    const loop = createFrameLoop({ ...r, doc: null })
    const task = vi.fn(() => false)
    loop.add(task)
    loop.add(task)
    expect(r.pending).toBe(1)
    r.frame(16)
    expect(task).toHaveBeenCalledTimes(1)
  })

  it('passes dt in seconds and clamps long gaps', () => {
    const r = fakeRaf()
    const loop = createFrameLoop({ ...r, doc: null })
    const dts: number[] = []
    loop.add((dt) => (dts.push(dt), dts.length < 3))
    r.frame(1000)
    r.frame(1016)
    r.frame(3000)
    expect(dts[0]).toBeCloseTo(1 / 60)
    expect(dts[1]).toBeCloseTo(0.016)
    expect(dts[2]).toBe(MAX_DT)
  })

  it('pauses while the tab is hidden and resumes when it shows again', () => {
    const r = fakeRaf()
    const doc = fakeDoc()
    const loop = createFrameLoop({ ...r, doc })
    const task = vi.fn(() => true)
    loop.add(task)
    r.frame(16)
    doc.hidden = true
    doc.fire()
    expect(loop.running).toBe(false)
    expect(r.frame(32)).toBe(false)
    loop.add(vi.fn(() => true))
    expect(loop.running).toBe(false)
    doc.hidden = false
    doc.fire()
    expect(loop.running).toBe(true)
    r.frame(5000)
    expect(task).toHaveBeenCalledTimes(2)
  })

  it('remove stops the loop when nothing is left', () => {
    const r = fakeRaf()
    const loop = createFrameLoop({ ...r, doc: null })
    const task = () => true
    loop.add(task)
    loop.remove(task)
    expect(loop.running).toBe(false)
    expect(r.pending).toBe(0)
  })

  it('keeps the other tasks running when one throws', () => {
    const r = fakeRaf()
    const loop = createFrameLoop({ ...r, doc: null })
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const good = vi.fn(() => true)
    loop.add(() => {
      throw new Error('boom')
    })
    loop.add(good)
    r.frame(16)
    r.frame(32)
    expect(good).toHaveBeenCalledTimes(2)
    expect(loop.size).toBe(1)
    err.mockRestore()
  })

  it('destroy drops everything and stops listening', () => {
    const r = fakeRaf()
    const doc = fakeDoc()
    const loop = createFrameLoop({ ...r, doc })
    loop.add(() => true)
    expect(doc.count).toBe(1)
    loop.destroy()
    expect(loop.size).toBe(0)
    expect(loop.running).toBe(false)
    expect(doc.count).toBe(0)
  })
})
