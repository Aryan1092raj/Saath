// @vitest-environment jsdom
import '../test/failOnConsole'
import { afterEach, describe, expect, it } from 'vitest'
import { cursorStateFor, installCursor, type CursorHandle } from './Cursor'
import { manualLoop, pointer } from '../hooks/fxTestUtils'

function el(html: string, sel: string): Element {
  document.body.innerHTML = html
  return document.querySelector(sel)!
}

describe('cursorStateFor', () => {
  afterEach(() => {
    document.body.innerHTML = ''
  })

  it('reads the label from the nearest data-cursor', () => {
    expect(cursorStateFor(el('<div data-cursor="Drag"><span id="t">x</span></div>', '#t'))).toEqual({ mode: 'label', label: 'Drag', kind: 'disc' })
  })

  it('lets the innermost control win over a draggable scene', () => {
    expect(cursorStateFor(el('<div data-cursor="Drag"><button id="t">b</button></div>', '#t')).mode).toBe('hover')
    expect(cursorStateFor(el('<div data-cursor="Drag"><button data-cursor="Play" id="t">b</button></div>', '#t'))).toEqual({
      mode: 'label',
      label: 'Play',
      kind: 'tag',
    })
  })

  it('says Close over an open disclosure', () => {
    expect(cursorStateFor(el('<button data-cursor="Open" aria-expanded="true" id="t">q</button>', '#t')).label).toBe('Close')
    expect(cursorStateFor(el('<button data-cursor="Open" aria-expanded="false" id="t">q</button>', '#t')).label).toBe('Open')
  })

  it('gives text fields, selects and iframes the system cursor', () => {
    expect(cursorStateFor(el('<div data-cursor="Drag"><input id="t" /></div>', '#t')).mode).toBe('native')
    expect(cursorStateFor(el('<input type="search" id="t" />', '#t')).mode).toBe('native')
    expect(cursorStateFor(el('<textarea id="t"></textarea>', '#t')).mode).toBe('native')
    expect(cursorStateFor(el('<iframe id="t"></iframe>', '#t')).mode).toBe('native')
    expect(cursorStateFor(el('<div contenteditable="true"><b id="t">x</b></div>', '#t')).mode).toBe('native')
    expect(cursorStateFor(el('<input type="checkbox" id="t" />', '#t')).mode).toBe('hover')
  })

  it('knows a few classes it cannot add attributes to', () => {
    expect(cursorStateFor(el('<div class="orb-stage"><canvas id="t"></canvas></div>', '#t'))).toEqual({ mode: 'label', label: 'Drag', kind: 'disc' })
    const talk = cursorStateFor(el('<div class="orb-stage"><button class="talk-btn" id="t"></button></div>', '#t'))
    expect(talk).toEqual({ mode: 'label', label: 'Talk', kind: 'tag' })
  })

  it('marks disabled controls and plain text', () => {
    expect(cursorStateFor(el('<button disabled id="t">x</button>', '#t')).mode).toBe('disabled')
    expect(cursorStateFor(el('<p id="t">hello</p>', '#t')).mode).toBe('default')
    expect(cursorStateFor(el('<div data-cursor="none"><a href="#" id="t">x</a></div>', '#t')).mode).toBe('hover')
    expect(cursorStateFor(null).mode).toBe('default')
  })
})

describe('installCursor', () => {
  let c: CursorHandle | null = null
  afterEach(() => {
    c?.destroy()
    c = null
    document.body.innerHTML = ''
  })

  it('mounts hidden and decorative, and shows on the first mouse move', () => {
    const { loop, step } = manualLoop()
    c = installCursor(loop)
    const host = document.querySelector<HTMLElement>('.fx-cursor')!
    expect(host.getAttribute('aria-hidden')).toBe('true')
    expect(host.dataset.hidden).toBe('true')
    expect(document.documentElement.classList.contains('fx-cursor-on')).toBe(false)

    document.dispatchEvent(pointer('pointermove', { clientX: 40, clientY: 60 }))
    expect(host.dataset.hidden).toBeUndefined()
    expect(document.documentElement.classList.contains('fx-cursor-on')).toBe(true)
    step(1)
    expect(host.querySelector<HTMLElement>('.fx-dot')!.style.transform).toBe('translate3d(40px, 60px, 0px)')
  })

  it('the ring trails the dot and catches up', () => {
    const { loop, step } = manualLoop()
    c = installCursor(loop)
    const ring = document.querySelector<HTMLElement>('.fx-ring')!
    document.dispatchEvent(pointer('pointermove', { clientX: 0, clientY: 0 }))
    step(2)
    document.dispatchEvent(pointer('pointermove', { clientX: 200, clientY: 0 }))
    step(1)
    const x1 = Number.parseFloat(ring.style.transform.slice('translate3d('.length))
    expect(x1).toBeGreaterThan(0)
    expect(x1).toBeLessThan(200)
    step(90)
    expect(ring.style.transform).toBe('translate3d(200px, 0px, 0px)')
    expect(loop.size).toBe(0)
  })

  it('shows the label from data-cursor and hands over to the system cursor in text fields', () => {
    const { loop } = manualLoop()
    document.body.innerHTML = '<div data-cursor="Drag" id="scene"></div><input id="name" />'
    c = installCursor(loop)
    document.getElementById('scene')!.dispatchEvent(pointer('pointerover'))
    expect(c.state).toEqual({ mode: 'label', label: 'Drag', kind: 'disc' })
    expect(document.querySelector('.fx-ring-label')!.textContent).toBe('Drag')
    expect(document.querySelector<HTMLElement>('.fx-cursor')!.dataset.mode).toBe('label')

    document.getElementById('name')!.dispatchEvent(pointer('pointerover'))
    expect(document.documentElement.classList.contains('fx-native')).toBe(true)
  })

  it('gives the system cursor back for touch and hides when the mouse leaves the window', () => {
    const { loop } = manualLoop()
    c = installCursor(loop)
    const host = document.querySelector<HTMLElement>('.fx-cursor')!
    document.dispatchEvent(pointer('pointermove', { clientX: 5, clientY: 5 }))
    document.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: null }))
    expect(host.dataset.hidden).toBe('true')
    document.dispatchEvent(pointer('pointermove', { clientX: 5, clientY: 5 }))
    document.dispatchEvent(pointer('pointermove', { clientX: 5, clientY: 5, pointerType: 'touch' }))
    expect(document.documentElement.classList.contains('fx-cursor-on')).toBe(false)
    expect(host.dataset.hidden).toBe('true')
  })

  it('destroy removes everything', () => {
    const { loop } = manualLoop()
    c = installCursor(loop)
    document.dispatchEvent(pointer('pointermove', { clientX: 5, clientY: 5 }))
    c.destroy()
    c = null
    expect(document.querySelector('.fx-cursor')).toBeNull()
    expect(document.documentElement.className).toBe('')
  })
})
