// @vitest-environment jsdom
import '../test/failOnConsole'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Motes, burstDots } from './Motes'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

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
})

describe('summary burst', () => {
  it('spreads the dots all the way round, within reach', () => {
    const dots = burstDots(18, 100)
    expect(dots).toHaveLength(18)
    expect(dots[0].angle).toBe(0)
    expect(Math.max(...dots.map((d) => d.angle))).toBeLessThan(360)
    expect(dots.every((d) => d.dist >= 55 && d.dist <= 100)).toBe(true)
    expect(dots.some((d) => d.them) && dots.some((d) => !d.them)).toBe(true)
    expect(burstDots(0)).toEqual([])
  })

  it('falls back to the CSS burst without WebGL', () => {
    window.matchMedia = vi.fn().mockReturnValue({ matches: false }) as unknown as typeof window.matchMedia
    act(() => root.render(<Motes burst />))
    expect(container.querySelectorAll('.burst-fallback i')).toHaveLength(18)
  })

  it('skips the burst when motion is reduced', () => {
    window.matchMedia = vi.fn().mockReturnValue({ matches: true }) as unknown as typeof window.matchMedia
    act(() => root.render(<Motes burst />))
    expect(container.querySelector('.burst-fallback')).toBeNull()
    expect(container.querySelector('.motes')).not.toBeNull()
  })
})
