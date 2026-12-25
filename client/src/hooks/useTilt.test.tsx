// @vitest-environment jsdom
import '../test/failOnConsole'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { canTilt, tiltFor, useTilt } from './useTilt'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const box = { left: 0, top: 0, width: 200, height: 100 }

function Panel() {
  return <div data-testid="p" ref={useTilt<HTMLDivElement>(6)} />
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
  vi.unstubAllGlobals()
})

function media(fine: boolean, reduced: boolean) {
  window.matchMedia = vi.fn((q: string) => ({
    matches: q.includes('reduced-motion') ? reduced : fine,
  })) as unknown as typeof window.matchMedia
}

describe('tilt math', () => {
  it('rests flat at the centre and leans toward the pointer', () => {
    expect(tiltFor(100, 50, box, 5)).toEqual({ rx: 0, ry: 0, px: 0, py: 0 })
    const corner = tiltFor(200, 0, box, 5)
    expect(corner).toEqual({ rx: 5, ry: 5, px: 1, py: -1 })
    expect(tiltFor(0, 100, box, 5)).toEqual({ rx: -5, ry: -5, px: -1, py: 1 })
  })

  it('clamps pointers outside the box and survives an empty box', () => {
    expect(tiltFor(900, 50, box, 4).ry).toBe(4)
    expect(tiltFor(10, 10, { left: 0, top: 0, width: 0, height: 0 })).toEqual({ rx: 0, ry: 0, px: 0, py: 0 })
  })
})

describe('tilt hook', () => {
  it('stays off with reduced motion or a touch screen', () => {
    media(true, true)
    expect(canTilt()).toBe(false)
    media(false, false)
    expect(canTilt()).toBe(false)
    act(() => root.render(<Panel />))
    const el = container.querySelector<HTMLElement>('[data-testid="p"]')!
    el.dispatchEvent(new PointerEvent('pointermove', { clientX: 5, clientY: 5, pointerType: 'mouse' }))
    expect(el.style.getPropertyValue('--tilt-x')).toBe('')
  })

  it('writes the tilt once a frame for a mouse and resets on leave', () => {
    media(true, false)
    const frames: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => frames.push(cb))
    vi.stubGlobal('cancelAnimationFrame', () => undefined)
    act(() => root.render(<Panel />))
    const el = container.querySelector<HTMLElement>('[data-testid="p"]')!
    el.getBoundingClientRect = () => ({ ...box, right: 200, bottom: 100, x: 0, y: 0, toJSON: () => ({}) })
    el.dispatchEvent(new PointerEvent('pointermove', { clientX: 200, clientY: 50, pointerType: 'mouse' }))
    el.dispatchEvent(new PointerEvent('pointermove', { clientX: 200, clientY: 50, pointerType: 'mouse' }))
    expect(frames).toHaveLength(1)
    frames.shift()!(0)
    expect(el.style.getPropertyValue('--tilt-y')).toBe('6deg')
    expect(el.dataset.tilt).toBe('on')
    el.dispatchEvent(new PointerEvent('pointerleave'))
    expect(el.style.getPropertyValue('--tilt-y')).toBe('0deg')
    expect(el.dataset.tilt).toBeUndefined()
  })
})
