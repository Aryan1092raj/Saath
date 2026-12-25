// @vitest-environment jsdom
import '../test/failOnConsole'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BURST_DOTS, burstDots, burstTarget, installClickBurst } from './clickBurst'

describe('burstDots', () => {
  it('spreads the dots around the circle a short way out', () => {
    const d = burstDots()
    expect(d).toHaveLength(BURST_DOTS)
    d.forEach((p, i) => {
      expect(Math.abs(p.a - (360 / BURST_DOTS) * i)).toBeLessThanOrEqual(9)
      expect(p.d).toBeGreaterThanOrEqual(14)
      expect(p.d).toBeLessThanOrEqual(24)
    })
  })
})

describe('click burst', () => {
  let off: (() => void) | null = null
  afterEach(() => {
    off?.()
    off = null
    document.body.innerHTML = ''
    vi.useRealTimers()
  })

  it('finds buttons but not disabled or opted-out ones', () => {
    document.body.innerHTML = '<button id="a"><span id="s">x</span></button><button id="b" disabled></button><div data-burst="off"><button id="c"></button></div>'
    expect(burstTarget(document.getElementById('s'))?.id).toBe('a')
    expect(burstTarget(document.getElementById('b'))).toBeNull()
    expect(burstTarget(document.getElementById('c'))).toBeNull()
  })

  it('bursts at the click point for a mouse or tap, not for the keyboard, and cleans up', () => {
    vi.useFakeTimers()
    document.body.innerHTML = '<button id="a">x</button>'
    off = installClickBurst()
    const btn = document.getElementById('a')!
    btn.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 }))
    expect(document.querySelector('.fx-burst')).toBeNull()
    btn.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1, clientX: 30, clientY: 40 }))
    const b = document.querySelector<HTMLElement>('.fx-burst')!
    expect(b.getAttribute('aria-hidden')).toBe('true')
    expect(b.children).toHaveLength(BURST_DOTS)
    expect(b.style.transform).toContain('30px')
    vi.advanceTimersByTime(400)
    expect(document.querySelector('.fx-burst')).toBeNull()
  })
})
