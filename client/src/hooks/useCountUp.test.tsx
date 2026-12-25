// @vitest-environment jsdom
import '../test/failOnConsole'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { countAt, easeOutCubic, useCountUp } from './useCountUp'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function Show({ n }: { n: number }) {
  return <span>{useCountUp(n, 300)}</span>
}

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.restoreAllMocks()
})

describe('count up', () => {
  it('eases from start to end', () => {
    expect(easeOutCubic(0)).toBe(0)
    expect(easeOutCubic(1)).toBe(1)
    expect(easeOutCubic(2)).toBe(1)
    expect(easeOutCubic(0.5)).toBeGreaterThan(0.5)
    expect(countAt(0, 10, 0, 300)).toBe(0)
    expect(countAt(0, 10, 300, 300)).toBe(10)
    expect(countAt(0, 10, 150, 300)).toBeGreaterThan(5)
    expect(countAt(3, 9, 50, 0)).toBe(9)
  })

  it('shows the number at once when motion is reduced', () => {
    window.matchMedia = vi.fn().mockReturnValue({ matches: true }) as unknown as typeof window.matchMedia
    act(() => root.render(<Show n={7} />))
    expect(container.textContent).toBe('7')
  })

  it('counts up frame by frame otherwise', () => {
    window.matchMedia = vi.fn().mockReturnValue({ matches: false }) as unknown as typeof window.matchMedia
    const frames: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => frames.push(cb))
    vi.stubGlobal('cancelAnimationFrame', () => undefined)
    const t0 = performance.now()
    act(() => root.render(<Show n={8} />))
    expect(container.textContent).toBe('0')
    act(() => frames.shift()!(t0 + 150))
    const mid = Number(container.textContent)
    expect(mid).toBeGreaterThan(0)
    expect(mid).toBeLessThan(8)
    act(() => frames.shift()!(t0 + 400))
    expect(container.textContent).toBe('8')
    vi.unstubAllGlobals()
  })
})
