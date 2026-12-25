import { createFrameLoop, type FrameLoop } from './frameLoop'

/** A frame loop driven by hand: `step(n)` runs n frames of 1/60 s. */
export function manualLoop(): { loop: FrameLoop; step: (n?: number) => void } {
  let cb: FrameRequestCallback | null = null
  let t = 0
  const loop = createFrameLoop({
    raf: (f) => {
      cb = f
      return 1
    },
    caf: () => {
      cb = null
    },
    doc: null,
  })
  return {
    loop,
    step(n = 1) {
      for (let i = 0; i < n && cb; i++) {
        const f = cb
        cb = null
        t += 1000 / 60
        f(t)
      }
    },
  }
}

/** jsdom has no PointerEvent: a MouseEvent with a pointerType does the job. */
export function pointer(type: string, init: MouseEventInit & { pointerType?: string } = {}): MouseEvent {
  const e = new MouseEvent(type, { bubbles: true, cancelable: true, ...init })
  Object.defineProperty(e, 'pointerType', { value: init.pointerType ?? 'mouse' })
  return e
}

export function stubRect(el: Element, r: { left: number; top: number; width: number; height: number }) {
  el.getBoundingClientRect = () =>
    ({ ...r, x: r.left, y: r.top, right: r.left + r.width, bottom: r.top + r.height, toJSON: () => r }) as DOMRect
}

/** matchMedia that answers from a set of matching queries, with change events. */
export function mockMatchMedia(matching: Set<string>) {
  const lists = new Map<string, { listeners: Set<() => void> }>()
  window.matchMedia = ((q: string) => {
    const entry = lists.get(q) ?? { listeners: new Set<() => void>() }
    lists.set(q, entry)
    return {
      get matches() {
        return matching.has(q)
      },
      media: q,
      addEventListener: (_: string, l: () => void) => entry.listeners.add(l),
      removeEventListener: (_: string, l: () => void) => entry.listeners.delete(l),
    } as unknown as MediaQueryList
  }) as typeof window.matchMedia
  return {
    fire() {
      lists.forEach((e) => e.listeners.forEach((l) => l()))
    },
  }
}

export const FINE = '(hover: hover) and (pointer: fine)'
export const REDUCED = '(prefers-reduced-motion: reduce)'
