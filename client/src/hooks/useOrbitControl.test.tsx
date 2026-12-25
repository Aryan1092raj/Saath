// @vitest-environment jsdom
import '../test/failOnConsole'
import { act, useRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BRIDGE_ORBIT, CONSTELLATION_SPIN } from '../three/interaction'
import { useOrbitControl, type OrbitControl } from './useOrbitControl'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root
let control: { current: OrbitControl } | null = null
let api: ReturnType<typeof useOrbitControl> | null = null

function Probe({ reduced = false, spin = false, host = 'self' as 'self' | 'parent' }) {
  const ref = useRef<HTMLDivElement>(null)
  api = useOrbitControl(ref, {
    options: spin ? CONSTELLATION_SPIN : BRIDGE_ORBIT,
    reduced,
    keyboard: true,
    parallax: true,
    cssVars: true,
    host,
    ignore: 'button',
  })
  control = api.ctl
  return (
    <div className="host">
      <div ref={ref} className="stage" tabIndex={0}>
        <button type="button">hold</button>
      </div>
    </div>
  )
}

const stage = () => container.querySelector('.stage') as HTMLDivElement

function pointer(el: Element, type: string, x: number, y: number, extra: Partial<PointerEventInit> = {}) {
  el.dispatchEvent(
    new PointerEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, pointerId: 1, pointerType: 'mouse', button: 0, ...extra }),
  )
}

beforeEach(() => {
  control = null
  api = null
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  // Frames run only when the test steps them.
  vi.stubGlobal('requestAnimationFrame', vi.fn(() => 1))
  vi.stubGlobal('cancelAnimationFrame', vi.fn())
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

describe('useOrbitControl', () => {
  it('turns with arrow keys and writes the angle for CSS fallbacks', () => {
    act(() => root.render(<Probe />))
    act(() => {
      stage().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }))
    })
    expect(control!.current.orbit.yaw).toBeCloseTo(BRIDGE_ORBIT.keyStep)
    expect(stage().style.getPropertyValue('--orbit-yaw')).toBe(`${((BRIDGE_ORBIT.keyStep * 180) / Math.PI).toFixed(2)}deg`)
    // keys pressed on a child (the orb buttons) bubble up and work too
    act(() => {
      container.querySelector('button')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }))
    })
    expect(control!.current.orbit.yaw).toBeCloseTo(0)
  })

  it('starts a mouse drag after a few pixels, marks it, and lets go', () => {
    act(() => root.render(<Probe />))
    const el = stage()
    act(() => {
      pointer(el, 'pointerdown', 100, 100)
      pointer(el, 'pointermove', 102, 100) // under the threshold: still a click
    })
    expect(control!.current.dragged).toBe(false)
    act(() => {
      pointer(el, 'pointermove', 140, 100)
      pointer(el, 'pointermove', 160, 110)
    })
    expect(control!.current.dragged).toBe(true)
    expect(control!.current.orbit.dragging).toBe(true)
    expect(control!.current.orbit.yaw).toBeGreaterThan(0)
    expect(el.dataset.dragging).toBe('true')
    act(() => pointer(el, 'pointerup', 160, 110))
    expect(control!.current.orbit.dragging).toBe(false)
    expect(el.dataset.dragging).toBeUndefined()
  })

  it('never starts a drag on an ignored element such as the hold button', () => {
    act(() => root.render(<Probe />))
    const button = container.querySelector('button')!
    act(() => {
      pointer(button, 'pointerdown', 100, 100)
      pointer(button, 'pointermove', 180, 100)
    })
    expect(control!.current.dragged).toBe(false)
    expect(control!.current.orbit.yaw).toBe(0)
  })

  it('leaves a vertical finger swipe to the page and takes a sideways one', () => {
    act(() => root.render(<Probe />))
    const el = stage()
    act(() => {
      pointer(el, 'pointerdown', 100, 100, { pointerType: 'touch' })
      pointer(el, 'pointermove', 102, 140, { pointerType: 'touch' })
      pointer(el, 'pointermove', 160, 140, { pointerType: 'touch' })
    })
    expect(control!.current.orbit.yaw).toBe(0)
    act(() => {
      pointer(el, 'pointerup', 160, 140, { pointerType: 'touch' })
      pointer(el, 'pointerdown', 100, 100, { pointerType: 'touch' })
      pointer(el, 'pointermove', 130, 104, { pointerType: 'touch' })
      pointer(el, 'pointermove', 160, 140, { pointerType: 'touch' })
    })
    expect(control!.current.orbit.yaw).toBeGreaterThan(0)
    expect(control!.current.orbit.pitch).toBe(0) // touch turns sideways only
  })

  it('snaps back at once on release in reduced motion and asks for a frame', () => {
    act(() => root.render(<Probe reduced />))
    const frame = vi.fn()
    control!.current.invalidate = frame
    const el = stage()
    act(() => {
      pointer(el, 'pointerdown', 100, 100)
      pointer(el, 'pointermove', 160, 100)
    })
    expect(control!.current.orbit.yaw).toBeGreaterThan(0)
    expect(frame).toHaveBeenCalled()
    act(() => pointer(el, 'pointerup', 160, 100))
    expect(control!.current.orbit.yaw).toBe(0)
    expect(requestAnimationFrame).not.toHaveBeenCalled()
  })

  it('keeps a free spin where it was left in reduced motion', () => {
    act(() => root.render(<Probe reduced spin />))
    const el = stage()
    act(() => {
      pointer(el, 'pointerdown', 100, 100)
      pointer(el, 'pointermove', 200, 100)
      pointer(el, 'pointerup', 200, 100)
    })
    expect(control!.current.orbit.yaw).toBeGreaterThan(0.5)
  })

  it('tracks hover and pulses, and can listen on the parent', () => {
    act(() => root.render(<Probe host="parent" />))
    const host = container.querySelector('.host')!
    act(() => pointer(host, 'pointermove', 10, 10))
    expect(control!.current.pointer.inside).toBe(true)
    act(() => host.dispatchEvent(new PointerEvent('pointerleave', { pointerType: 'mouse' })))
    expect(control!.current.pointer.inside).toBe(false)
    act(() => api!.pulse('you'))
    expect(control!.current.pulses.map((p) => p.id)).toEqual(['you'])
    act(() => api!.setHover('them'))
    expect(control!.current.hover).toBe('them')
  })
})
