// @vitest-environment jsdom
import '../test/failOnConsole'
import { afterEach, describe, expect, it } from 'vitest'
import { installFx, type FxHandle } from './installFx'
import { FINE, REDUCED, manualLoop, mockMatchMedia, pointer } from './fxTestUtils'
import { motionFxAllowed, pointerFxAllowed } from './fxEnv'

let fx: FxHandle | null = null
afterEach(() => {
  fx?.destroy()
  fx = null
  document.body.innerHTML = ''
  document.documentElement.className = ''
})

describe('fx environment', () => {
  it('pointer effects need a fine pointer and motion allowed', () => {
    mockMatchMedia(new Set([FINE]))
    expect(pointerFxAllowed()).toBe(true)
    expect(motionFxAllowed()).toBe(true)
    mockMatchMedia(new Set())
    expect(pointerFxAllowed()).toBe(false)
    expect(motionFxAllowed()).toBe(true)
    mockMatchMedia(new Set([FINE, REDUCED]))
    expect(pointerFxAllowed()).toBe(false)
    expect(motionFxAllowed()).toBe(false)
  })
})

describe('installFx', () => {
  it('mounts the cursor, magnet and tilt with a mouse', async () => {
    mockMatchMedia(new Set([FINE]))
    fx = installFx(manualLoop().loop)
    await fx.ready
    expect(fx.pointer).toBe(true)
    expect(fx.burst).toBe(true)
    expect(document.querySelector('.fx-cursor')).not.toBeNull()
    expect(document.documentElement.classList.contains('fx-on')).toBe(true)
  })

  it('touch screens get no cursor, magnet or tilt, but keep click bursts', async () => {
    mockMatchMedia(new Set())
    const { loop } = manualLoop()
    fx = installFx(loop)
    await fx.ready
    expect(fx.pointer).toBe(false)
    expect(fx.burst).toBe(true)
    expect(document.querySelector('.fx-cursor')).toBeNull()
    document.body.insertAdjacentHTML('beforeend', '<button class="btn-primary">x</button>')
    document.dispatchEvent(pointer('pointermove', { clientX: 1, clientY: 1 }))
    expect(loop.size).toBe(0)
  })

  it('reduced motion turns every moving effect off but keeps back to top', async () => {
    mockMatchMedia(new Set([FINE, REDUCED]))
    fx = installFx(manualLoop().loop)
    await fx.ready
    expect(fx.pointer).toBe(false)
    expect(fx.burst).toBe(false)
    expect(document.querySelector('.fx-cursor')).toBeNull()
    expect(document.querySelector('.fx-top')).not.toBeNull()
  })

  it('keeps the system cursor in forced-colors mode', async () => {
    mockMatchMedia(new Set([FINE, '(forced-colors: active)']))
    fx = installFx(manualLoop().loop)
    await fx.ready
    expect(fx.pointer).toBe(true)
    expect(document.querySelector('.fx-cursor')).toBeNull()
  })

  it('follows media query changes live', async () => {
    const matching = new Set([FINE])
    const mm = mockMatchMedia(matching)
    fx = installFx(manualLoop().loop)
    await fx.ready
    expect(fx.pointer).toBe(true)
    matching.add(REDUCED)
    mm.fire()
    expect(fx.pointer).toBe(false)
    expect(fx.burst).toBe(false)
    expect(document.querySelector('.fx-cursor')).toBeNull()
    matching.delete(REDUCED)
    mm.fire()
    await fx.ready
    expect(fx.pointer).toBe(true)
    expect(document.querySelectorAll('.fx-cursor')).toHaveLength(1)
  })

  it('does not mount the group if motion is turned off while it loads', async () => {
    const matching = new Set([FINE])
    const mm = mockMatchMedia(matching)
    fx = installFx(manualLoop().loop)
    matching.add(REDUCED)
    mm.fire()
    await fx.ready
    expect(fx.pointer).toBe(false)
    expect(document.querySelector('.fx-cursor')).toBeNull()
  })

  it('destroy removes everything it added', async () => {
    mockMatchMedia(new Set([FINE]))
    fx = installFx(manualLoop().loop)
    await fx.ready
    fx.destroy()
    fx = null
    expect(document.querySelector('.fx-cursor, .fx-top, .fx-progress')).toBeNull()
    expect(document.documentElement.classList.contains('fx-on')).toBe(false)
  })
})
