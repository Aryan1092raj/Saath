// @vitest-environment jsdom
import '../test/failOnConsole'
import { afterEach, describe, expect, it } from 'vitest'
import { TILT_MAX, cardTilt, installCardTilt, tiltAngles, tiltMaxFor } from './cardTilt'
import { manualLoop, pointer, stubRect } from './fxTestUtils'

describe('cardTilt', () => {
  const card = { left: 0, top: 0, width: 300, height: 200 }

  it('tilts toward the pointer, at most ~6 degrees', () => {
    const t = cardTilt(300, 0, card)
    expect(t.ry).toBe(TILT_MAX)
    expect(t.rx).toBe(TILT_MAX)
    expect(cardTilt(150, 100, card)).toMatchObject({ rx: 0, ry: 0 })
    expect(cardTilt(0, 200, card)).toMatchObject({ rx: -TILT_MAX, ry: -TILT_MAX })
  })

  it('clamps a pointer outside the card', () => {
    expect(cardTilt(5000, -5000, card).ry).toBe(TILT_MAX)
  })

  it('tilts wide or tall cards less around that axis', () => {
    const wide = tiltAngles(1, 0, 760, 80)
    expect(wide.ry).toBe(3)
    const tall = tiltAngles(0, 1, 200, 520)
    expect(tall.rx).toBe(-3)
  })
})

describe('tiltMaxFor', () => {
  it('reads data-tilt-card', () => {
    const el = document.createElement('div')
    expect(tiltMaxFor(el)).toBe(TILT_MAX)
    el.dataset.tiltCard = '2'
    expect(tiltMaxFor(el)).toBe(2)
    el.dataset.tiltCard = '40'
    expect(tiltMaxFor(el)).toBe(12)
  })
})

describe('installCardTilt', () => {
  let off: (() => void) | null = null
  afterEach(() => {
    off?.()
    off = null
    document.body.innerHTML = ''
  })

  it('tilts a feature card under the mouse, adds a highlight, and lets go when it leaves', () => {
    document.body.innerHTML = '<ul><li class="feature"><h3>Title</h3></li></ul><p id="away">x</p>'
    const card = document.querySelector<HTMLElement>('.feature')!
    stubRect(card, { left: 0, top: 0, width: 300, height: 200 })
    const { loop, step } = manualLoop()
    off = installCardTilt(loop)

    card.querySelector('h3')!.dispatchEvent(pointer('pointerover', { clientX: 290, clientY: 10 }))
    step(40)
    expect(card.dataset.tiltFx).toBe('on')
    expect(card.style.transform).toMatch(/rotateY\(5\.\d+deg\)/)
    expect(card.querySelector('.fx-glare')?.getAttribute('aria-hidden')).toBe('true')
    const glare = card.querySelector<HTMLElement>('.fx-glare')!
    expect(Number(glare.style.opacity)).toBeGreaterThan(0.9)
    expect(glare.querySelector('i')!.style.transform).toMatch(/^translate3d\(/)

    document.getElementById('away')!.dispatchEvent(pointer('pointerover', { clientX: 900, clientY: 900 }))
    step(120)
    expect(card.style.transform).toBe('')
    expect(card.dataset.tiltFx).toBeUndefined()
    expect(card.querySelector('.fx-glare')).toBeNull()
    expect(loop.size).toBe(0)
  })

  it('leaves touch, opted-out cards and hero tilt panels alone', () => {
    document.body.innerHTML = '<div class="feature" id="a"></div><div class="feature" data-tilt-card="off" id="b"></div><div class="tilt"><div class="feature" id="c"></div></div>'
    const { loop, step } = manualLoop()
    off = installCardTilt(loop)
    for (const id of ['a', 'b', 'c']) stubRect(document.getElementById(id)!, { left: 0, top: 0, width: 100, height: 100 })
    document.getElementById('a')!.dispatchEvent(pointer('pointerover', { clientX: 90, clientY: 10, pointerType: 'touch' }))
    document.getElementById('b')!.dispatchEvent(pointer('pointerover', { clientX: 90, clientY: 10 }))
    document.getElementById('c')!.dispatchEvent(pointer('pointerover', { clientX: 90, clientY: 10 }))
    step(10)
    for (const id of ['a', 'b', 'c']) expect(document.getElementById(id)!.style.transform).toBe('')
  })
})
