// @vitest-environment jsdom
import '../test/failOnConsole'
import { act, useRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installReveal, useReveal } from './useReveal'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

type Entry = { target: Element; isIntersecting: boolean }

class FakeIO {
  static last: FakeIO | null = null
  targets = new Set<Element>()
  constructor(readonly cb: (entries: Entry[]) => void) {
    FakeIO.last = this
  }
  observe(el: Element) {
    this.targets.add(el)
  }
  unobserve(el: Element) {
    this.targets.delete(el)
  }
  disconnect() {
    this.targets.clear()
  }
  fire(els: Element[]) {
    this.cb(els.map((target) => ({ target, isIntersecting: true })))
  }
}

let container: HTMLDivElement

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  window.matchMedia = vi.fn().mockReturnValue({ matches: false }) as unknown as typeof window.matchMedia
})

afterEach(() => {
  container.remove()
  vi.unstubAllGlobals()
  document.documentElement.classList.remove('reveal-on')
  FakeIO.last = null
})

describe('installReveal', () => {
  it('hides nothing when IntersectionObserver is missing (jsdom, old browsers)', () => {
    expect('IntersectionObserver' in window).toBe(false)
    container.innerHTML = '<div class="card">a</div><span data-reveal>b</span>'
    const stop = installReveal(container)
    expect(document.documentElement.classList.contains('reveal-on')).toBe(false)
    expect(container.querySelector('[data-rv]')).toBeNull()
    stop()
  })

  it('hides nothing when the user prefers reduced motion', () => {
    vi.stubGlobal('IntersectionObserver', FakeIO)
    window.matchMedia = vi.fn().mockReturnValue({ matches: true }) as unknown as typeof window.matchMedia
    container.innerHTML = '<div class="card">a</div>'
    installReveal(container)()
    expect(container.querySelector('[data-rv]')).toBeNull()
    expect(FakeIO.last).toBeNull()
  })

  it('waits blocks until they enter view, then staggers them in', async () => {
    vi.stubGlobal('IntersectionObserver', FakeIO)
    container.innerHTML =
      '<div class="card" id="a"></div><div class="chip" id="b"></div><p class="rise" id="c" style="--d: 0.1s"></p><p id="d"></p><div data-reveal="off" class="card" id="e"></div>'
    const stop = installReveal(container)
    const $ = (id: string) => container.querySelector<HTMLElement>(`#${id}`)!
    expect(document.documentElement.classList.contains('reveal-on')).toBe(true)
    expect($('a').dataset.rv).toBe('wait')
    expect($('c').dataset.rv).toBe('wait')
    expect($('d').dataset.rv).toBeUndefined()
    expect($('e').dataset.rv).toBeUndefined()

    FakeIO.last!.fire([$('a'), $('b'), $('c')])
    expect($('a').dataset.rv).toBe('in')
    expect($('a').style.getPropertyValue('--rv-d')).toBe('0ms')
    expect($('b').style.getPropertyValue('--rv-d')).toBe('45ms')
    expect($('c').style.getPropertyValue('--rv-d')).toBe('') // keeps its own --d

    // Blocks added later are picked up too.
    const late = document.createElement('li')
    late.setAttribute('data-reveal', '')
    container.appendChild(late)
    await Promise.resolve()
    expect(late.dataset.rv).toBe('wait')

    stop()
    expect(late.dataset.rv).toBe('in')
    expect(document.documentElement.classList.contains('reveal-on')).toBe(false)
  })
})

describe('useReveal', () => {
  let root: Root

  function Probe() {
    const ref = useRef<HTMLDivElement>(null)
    const shown = useReveal(ref)
    return <div ref={ref} data-shown={String(shown)} />
  }

  afterEach(() => act(() => root.unmount()))

  it('reports shown right away without IntersectionObserver', async () => {
    root = createRoot(container)
    await act(async () => root.render(<Probe />))
    expect(container.firstElementChild?.getAttribute('data-shown')).toBe('true')
  })

  it('flips to shown when the element intersects', async () => {
    vi.stubGlobal('IntersectionObserver', FakeIO)
    root = createRoot(container)
    await act(async () => root.render(<Probe />))
    const el = container.firstElementChild!
    expect(el.getAttribute('data-shown')).toBe('false')
    await act(async () => FakeIO.last!.fire([el]))
    expect(el.getAttribute('data-shown')).toBe('true')
  })
})
