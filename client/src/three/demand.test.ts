// @vitest-environment jsdom
import '../test/failOnConsole'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AMBIENT_FPS, demandFrameloop, motionFps } from './demand'

afterEach(() => vi.restoreAllMocks())

function media(matching: string[]) {
  window.matchMedia = vi.fn((q: string) => ({ matches: matching.some((m) => q.includes(m)) })) as unknown as typeof window.matchMedia
}

describe('frame budget', () => {
  it('runs moving scenes at 60 on capable desktops', () => {
    media([])
    vi.spyOn(navigator, 'hardwareConcurrency', 'get').mockReturnValue(8)
    expect(motionFps()).toBe(60)
  })

  it('caps phones and low-end devices at 30', () => {
    media(['max-width: 767px'])
    vi.spyOn(navigator, 'hardwareConcurrency', 'get').mockReturnValue(8)
    expect(motionFps()).toBe(30)
    media([])
    vi.spyOn(navigator, 'hardwareConcurrency', 'get').mockReturnValue(4)
    expect(motionFps()).toBe(30)
    expect(AMBIENT_FPS).toBeLessThanOrEqual(30)
  })

  it('renders on demand while visible and not at all when hidden', () => {
    expect(demandFrameloop(true)).toBe('demand')
    expect(demandFrameloop(false)).toBe('never')
  })
})
