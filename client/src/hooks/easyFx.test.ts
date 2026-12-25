// @vitest-environment jsdom
import '../test/failOnConsole'
import { afterEach, describe, expect, it } from 'vitest'
import { installFx, type FxHandle } from './installFx'
import { FINE, manualLoop, mockMatchMedia } from './fxTestUtils'
import { easyModeOn, motionFxAllowed, pointerFxAllowed } from './fxEnv'
import { applyEasy } from '../lib/elderApi'

let fx: FxHandle | null = null
afterEach(() => {
  fx?.destroy()
  fx = null
  applyEasy(false)
  document.body.innerHTML = ''
  document.documentElement.className = ''
})

const settle = () => new Promise((r) => setTimeout(r, 0))

describe('easy mode turns pointer effects off', () => {
  it('no cursor, magnet, tilt or bursts while data-easy is set', () => {
    mockMatchMedia(new Set([FINE]))
    expect(pointerFxAllowed()).toBe(true)
    applyEasy(true, 'ta-IN')
    expect(easyModeOn()).toBe(true)
    expect(pointerFxAllowed()).toBe(false)
    expect(motionFxAllowed()).toBe(false)
    expect(document.documentElement.style.getPropertyValue('--easy-hold')).toBe('"அழுத்திப் பேசுங்கள்"')
    applyEasy(false)
    expect(document.documentElement.hasAttribute('data-easy')).toBe(false)
    expect(document.documentElement.style.getPropertyValue('--easy-hold')).toBe('')
    expect(pointerFxAllowed()).toBe(true)
  })

  it('installFx takes the cursor down when easy mode turns on, and back when it turns off', async () => {
    mockMatchMedia(new Set([FINE]))
    fx = installFx(manualLoop().loop)
    await fx.ready
    expect(document.querySelector('.fx-cursor')).not.toBeNull()

    applyEasy(true, 'hi-IN')
    await settle() // the attribute observer runs as a microtask
    expect(fx.pointer).toBe(false)
    expect(fx.burst).toBe(false)
    expect(document.querySelector('.fx-cursor')).toBeNull()
    expect(document.documentElement.classList.contains('fx-on')).toBe(false)

    applyEasy(false)
    await settle()
    await fx.ready
    expect(fx.pointer).toBe(true)
    expect(document.querySelector('.fx-cursor')).not.toBeNull()
  })

  it('never starts the pointer group when the app opens in easy mode', async () => {
    mockMatchMedia(new Set([FINE]))
    applyEasy(true, 'en-IN')
    fx = installFx(manualLoop().loop)
    await fx.ready
    expect(fx.pointer).toBe(false)
    expect(document.querySelector('.fx-cursor')).toBeNull()
  })
})
