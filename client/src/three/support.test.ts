// @vitest-environment jsdom
import '../test/failOnConsole'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { canUse3D, isLowEnd, prefersReducedMotion, qualityOverride, readDeviceHints, resetWebGLCache } from './support'
import { frameloopFor } from './canvas'

function mockMedia(matching: string[]) {
  window.matchMedia = vi.fn((q: string) => ({ matches: matching.some((m) => q.includes(m)) })) as unknown as typeof window.matchMedia
}

afterEach(() => {
  localStorage.clear()
  window.history.replaceState(null, '', '/')
  vi.restoreAllMocks()
})

describe('low-end detection', () => {
  it('flags four cores or fewer, 4 GB or less, and Data Saver', () => {
    expect(isLowEnd({ cores: 4 })).toBe(true)
    expect(isLowEnd({ cores: 2, memory: 8 })).toBe(true)
    expect(isLowEnd({ cores: 8, memory: 4 })).toBe(true)
    expect(isLowEnd({ cores: 8, memory: 8, saveData: true })).toBe(true)
  })

  it('leaves capable or unknown devices alone', () => {
    expect(isLowEnd({ cores: 8, memory: 8 })).toBe(false)
    expect(isLowEnd({ cores: 6 })).toBe(false)
    expect(isLowEnd({})).toBe(false)
  })

  it('reads the hints from navigator', () => {
    vi.spyOn(navigator, 'hardwareConcurrency', 'get').mockReturnValue(2)
    expect(readDeviceHints().cores).toBe(2)
    expect(isLowEnd()).toBe(true)
  })
})

describe('3D switch', () => {
  it('stays off in jsdom, which has no WebGL', () => {
    expect(canUse3D()).toBe(false)
  })

  it('lets the call orb run on a low-end device, unless 3D is switched off', () => {
    resetWebGLCache()
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Android tablet')
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ getExtension: () => null } as never)
    vi.spyOn(navigator, 'hardwareConcurrency', 'get').mockReturnValue(4)
    expect(canUse3D()).toBe(false)
    expect(canUse3D(true)).toBe(true)
    localStorage.setItem('saath.3d', 'off')
    expect(canUse3D(true)).toBe(false)
    resetWebGLCache()
  })

  it('remembers a ?3d= override from the address', () => {
    window.history.replaceState(null, '', '/?3d=off')
    expect(qualityOverride()).toBe('off')
    window.history.replaceState(null, '', '/')
    expect(qualityOverride()).toBe('off')
    localStorage.setItem('saath.3d', 'nonsense')
    expect(qualityOverride()).toBeNull()
  })
})

describe('motion', () => {
  it('reads reduced motion and picks a still frame loop for it', () => {
    mockMedia(['prefers-reduced-motion'])
    expect(prefersReducedMotion()).toBe(true)
    expect(frameloopFor(true, true)).toBe('demand')
    expect(frameloopFor(true, false)).toBe('always')
    expect(frameloopFor(false, false)).toBe('never')
  })
})
