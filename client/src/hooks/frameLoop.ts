/**
 * One requestAnimationFrame loop shared by the pointer effects (cursor,
 * magnetic buttons, card tilt, scroll progress). Tasks run once per frame in
 * the order they were added and return `true` to stay scheduled; anything
 * else drops them. The loop stops by itself when no task is left, and pauses
 * while the tab is hidden.
 */

/** A frame task. `dt` is in seconds, clamped to 1/20 s so springs never jump. */
export type FrameTask = (dt: number, now: number) => boolean | void

export interface FrameLoop {
  /** Schedules a task. Adding a task that is already scheduled does nothing. */
  add(task: FrameTask): void
  remove(task: FrameTask): void
  /** True while a frame is requested. */
  readonly running: boolean
  readonly size: number
  /** Drops every task and stops listening for visibility changes. */
  destroy(): void
}

/** The bit of `document` the loop needs: whether the tab is hidden, and when that changes. */
export interface VisibilitySource {
  readonly hidden: boolean
  addEventListener(type: 'visibilitychange', cb: () => void): void
  removeEventListener(type: 'visibilitychange', cb: () => void): void
}

export interface FrameLoopDeps {
  raf?: (cb: FrameRequestCallback) => number
  caf?: (id: number) => void
  doc?: VisibilitySource | null
}

export const MAX_DT = 1 / 20
const FIRST_DT = 1 / 60

export function createFrameLoop(deps: FrameLoopDeps = {}): FrameLoop {
  const raf = deps.raf ?? ((cb: FrameRequestCallback) => requestAnimationFrame(cb))
  const caf = deps.caf ?? ((id: number) => cancelAnimationFrame(id))
  const doc: VisibilitySource | null = deps.doc === undefined ? (typeof document === 'undefined' ? null : document) : deps.doc

  const tasks = new Set<FrameTask>()
  let id = 0
  let last = 0

  const hidden = () => doc?.hidden === true

  const tick = (now: number) => {
    id = 0
    const dt = last ? Math.min(Math.max((now - last) / 1000, 0), MAX_DT) : FIRST_DT
    last = now
    for (const task of [...tasks]) {
      let keep: boolean | void = false
      try {
        keep = task(dt, now)
      } catch (err) {
        // A broken effect must never take the others down with it.
        console.error(err)
      }
      if (keep !== true) tasks.delete(task)
    }
    request()
  }

  const request = () => {
    if (id || tasks.size === 0 || hidden()) {
      if (tasks.size === 0) last = 0
      return
    }
    id = raf(tick)
  }

  const stop = () => {
    if (id) caf(id)
    id = 0
    last = 0
  }

  const onVisibility = () => (hidden() ? stop() : request())
  doc?.addEventListener('visibilitychange', onVisibility)

  return {
    add(task) {
      tasks.add(task)
      request()
    },
    remove(task) {
      tasks.delete(task)
      if (tasks.size === 0) stop()
    },
    get running() {
      return id !== 0
    },
    get size() {
      return tasks.size
    },
    destroy() {
      tasks.clear()
      stop()
      doc?.removeEventListener('visibilitychange', onVisibility)
    },
  }
}

let shared: FrameLoop | null = null

/** The app-wide loop, created on first use. */
export function frameLoop(): FrameLoop {
  shared ??= createFrameLoop()
  return shared
}
