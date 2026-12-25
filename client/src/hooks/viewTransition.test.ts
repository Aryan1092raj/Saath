// @vitest-environment jsdom
import '../test/failOnConsole'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { canViewTransition, markViewTransitions, withViewTransition } from './viewTransition'

function setStart(fn: ((cb: () => void) => unknown) | undefined) {
  if (fn) Object.defineProperty(document, 'startViewTransition', { value: fn, configurable: true, writable: true })
  else Reflect.deleteProperty(document, 'startViewTransition')
}

afterEach(() => {
  setStart(undefined)
  document.documentElement.classList.remove('vt-on')
})

function media(reduced: boolean) {
  window.matchMedia = vi.fn().mockReturnValue({ matches: reduced }) as unknown as typeof window.matchMedia
}

describe('screen transitions', () => {
  it('just runs the update where View Transitions are missing', () => {
    media(false)
    const update = vi.fn()
    withViewTransition(update)
    expect(update).toHaveBeenCalledTimes(1)
    expect(canViewTransition()).toBe(false)
  })

  it('wraps the update in a View Transition where supported', () => {
    media(false)
    const start = vi.fn((cb: () => void) => cb())
    setStart(start)
    const update = vi.fn()
    withViewTransition(update)
    expect(start).toHaveBeenCalledTimes(1)
    expect(update).toHaveBeenCalledTimes(1)
    markViewTransitions()
    expect(document.documentElement.classList.contains('vt-on')).toBe(true)
  })

  it('skips the transition when motion is reduced', () => {
    media(true)
    const start = vi.fn()
    setStart(start)
    const update = vi.fn()
    withViewTransition(update)
    expect(start).not.toHaveBeenCalled()
    expect(update).toHaveBeenCalledTimes(1)
  })
})
