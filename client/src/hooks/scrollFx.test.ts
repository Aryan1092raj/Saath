// @vitest-environment jsdom
import '../test/failOnConsole'
import { afterEach, describe, expect, it } from 'vitest'
import { installScrollFx, isLongPage, scrollProgress, shouldShowTop } from './scrollFx'
import { manualLoop } from './fxTestUtils'

describe('scroll maths', () => {
  it('progress runs 0..1 over the scrollable height', () => {
    expect(scrollProgress(0, 3000, 1000)).toBe(0)
    expect(scrollProgress(1000, 3000, 1000)).toBe(0.5)
    expect(scrollProgress(5000, 3000, 1000)).toBe(1)
    expect(scrollProgress(10, 800, 1000)).toBe(0)
  })

  it('a long page has at least half a screen to scroll', () => {
    expect(isLongPage(1400, 1000)).toBe(false)
    expect(isLongPage(1600, 1000)).toBe(true)
  })

  it('back to top shows after one full screen', () => {
    expect(shouldShowTop(900, 1000)).toBe(false)
    expect(shouldShowTop(1001, 1000)).toBe(true)
  })
})

describe('installScrollFx', () => {
  let off: (() => void) | null = null
  afterEach(() => {
    off?.()
    off = null
    document.body.innerHTML = ''
    window.scrollY = 0
  })

  it('adds a hidden, untabbable back-to-top button and a decorative bar', () => {
    off = installScrollFx(manualLoop().loop, { reduced: () => true })
    const top = document.querySelector<HTMLButtonElement>('.fx-top')!
    expect(top.getAttribute('aria-label')).toBe('Back to top')
    expect(top.dataset.show).toBe('off')
    expect(top.tabIndex).toBe(-1)
    expect(top.getAttribute('aria-hidden')).toBe('true')
    expect(document.querySelector('.fx-progress')!.getAttribute('aria-hidden')).toBe('true')
  })

  it('shows the button a screen down, and its click moves focus to the page heading', () => {
    document.body.innerHTML = '<div id="root"><h1>FAQ</h1></div>'
    const { loop, step } = manualLoop()
    off = installScrollFx(loop, { reduced: () => true })
    window.scrollTo = (() => undefined) as typeof window.scrollTo
    ;(window as { scrollY: number }).scrollY = window.innerHeight + 10
    window.dispatchEvent(new Event('scroll'))
    step(1)
    const top = document.querySelector<HTMLButtonElement>('.fx-top')!
    expect(top.dataset.show).toBe('on')
    expect(top.tabIndex).toBe(0)
    expect(top.hasAttribute('aria-hidden')).toBe(false)
    top.click()
    expect(document.activeElement?.tagName).toBe('H1')
  })
})
