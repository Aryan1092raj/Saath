// @vitest-environment jsdom
import '../test/failOnConsole'
import { afterEach, describe, expect, it } from 'vitest'
import { MAGNET_MAX, MAGNET_RADIUS, installMagnetic, magneticOffset, strengthFor } from './magnetic'
import { manualLoop, pointer, stubRect } from './fxTestUtils'

const box = { left: 100, top: 100, width: 120, height: 44 }

describe('magneticOffset', () => {
  it('pulls toward the pointer inside the button', () => {
    const o = magneticOffset(200, 122, box)
    expect(o.x).toBeGreaterThan(0)
    expect(o.y).toBe(0)
  })

  it('reaches only ~60 px past the edge', () => {
    expect(magneticOffset(220 + MAGNET_RADIUS + 1, 122, box)).toEqual({ x: 0, y: 0 })
    expect(magneticOffset(220 + MAGNET_RADIUS - 10, 122, box).x).toBeGreaterThan(0)
  })

  it('fades out with distance from the edge', () => {
    const near = magneticOffset(225, 122, box, { max: 100 }).x
    const far = magneticOffset(270, 122, box, { max: 100 }).x
    expect(near).toBeGreaterThan(far)
    expect(far).toBeGreaterThan(0)
  })

  it('never pulls further than max', () => {
    const big = { left: 0, top: 0, width: 400, height: 400 }
    const o = magneticOffset(399, 399, big, { strength: 1 })
    expect(Math.hypot(o.x, o.y)).toBeLessThanOrEqual(MAGNET_MAX + 0.01)
    const o2 = magneticOffset(399, 0, big, { strength: 1, max: 4 })
    expect(Math.hypot(o2.x, o2.y)).toBeLessThanOrEqual(4.01)
  })

  it('does nothing for an element with no size', () => {
    expect(magneticOffset(0, 0, { left: 0, top: 0, width: 0, height: 0 })).toEqual({ x: 0, y: 0 })
  })
})

describe('strengthFor', () => {
  it('reads data-magnetic, and big buttons pull less', () => {
    const el = document.createElement('button')
    expect(strengthFor(el, box)).toBe(0.3)
    expect(strengthFor(el, { left: 0, top: 0, width: 120, height: 120 })).toBeLessThan(0.3)
    expect(strengthFor(el, { left: 0, top: 0, width: 600, height: 48 })).toBe(0.1)
    el.dataset.magnetic = '0.5'
    expect(strengthFor(el, box)).toBe(0.5)
    el.dataset.magnetic = '9'
    expect(strengthFor(el, box)).toBe(1)
  })
})

describe('installMagnetic', () => {
  let off: (() => void) | null = null
  afterEach(() => {
    off?.()
    off = null
    document.body.innerHTML = ''
  })

  it('moves a primary button toward the mouse and springs it back', () => {
    document.body.innerHTML = '<button class="btn btn-primary">Go</button>'
    const btn = document.querySelector('button')!
    stubRect(btn, box)
    const { loop, step } = manualLoop()
    off = installMagnetic(loop)

    document.dispatchEvent(pointer('pointermove', { clientX: 215, clientY: 140 }))
    step(30)
    expect(btn.dataset.mag).toBe('on')
    const [x, y] = btn.style.translate.split(' ').map((v) => Number.parseFloat(v))
    expect(x).toBeGreaterThan(1)
    expect(y).toBeGreaterThan(0)

    document.dispatchEvent(pointer('pointermove', { clientX: 600, clientY: 600 }))
    step(120)
    expect(btn.style.translate).toBe('')
    expect(btn.dataset.mag).toBeUndefined()
    expect(loop.size).toBe(0)
  })

  it('ignores touch, disabled buttons and data-magnetic="off"', () => {
    document.body.innerHTML =
      '<button class="btn-primary" id="a">A</button><button class="btn-primary" id="b" disabled>B</button><button data-magnetic="off" class="btn-primary" id="c">C</button>'
    const els = [...document.querySelectorAll('button')]
    els.forEach((el) => stubRect(el, box))
    const { loop, step } = manualLoop()
    off = installMagnetic(loop)

    document.dispatchEvent(pointer('pointermove', { clientX: 210, clientY: 130, pointerType: 'touch' }))
    step(10)
    expect(els[0].style.translate).toBe('')

    document.dispatchEvent(pointer('pointermove', { clientX: 210, clientY: 130 }))
    step(10)
    expect(els[0].style.translate).not.toBe('')
    expect(els[1].style.translate).toBe('')
    expect(els[2].style.translate).toBe('')
  })

  it('cleans up after itself', () => {
    document.body.innerHTML = '<button class="btn-primary">Go</button>'
    const btn = document.querySelector('button')!
    stubRect(btn, box)
    const { loop, step } = manualLoop()
    off = installMagnetic(loop)
    document.dispatchEvent(pointer('pointermove', { clientX: 210, clientY: 130 }))
    step(5)
    off()
    off = null
    expect(btn.style.translate).toBe('')
    document.dispatchEvent(pointer('pointermove', { clientX: 210, clientY: 130 }))
    expect(loop.size).toBe(0)
  })
})
