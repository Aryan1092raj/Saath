// @vitest-environment jsdom
import '../test/failOnConsole'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { SplitText, graphemes, resetSplitPlays } from './SplitText'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root
beforeEach(() => {
  resetSplitPlays()
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const parts = ['Talk in ', { em: 'their', className: 'them' }, ' language.']

describe('SplitText', () => {
  it('keeps the sentence whole for screen readers and hides the letters', () => {
    act(() => root.render(<h1><SplitText id="t" parts={parts} /></h1>))
    expect(container.querySelector('.sr-only')!.textContent).toBe('Talk in their language.')
    const split = container.querySelector('.split')!
    expect(split.getAttribute('aria-hidden')).toBe('true')
    expect(split.textContent).toBe('Talk in their language.')
    const chars = container.querySelectorAll('.split-ch')
    expect(chars).toHaveLength('Talkintheirlanguage.'.length)
    expect((chars[4] as HTMLElement).style.getPropertyValue('--i')).toBe('4')
    const em = container.querySelector('em')!
    expect(em.className).toBe('shimmer them')
    expect(em.dataset.text).toBe('their')
    expect(container.querySelectorAll('.split-word')).toHaveLength(4)
  })

  it('animates only the first time it mounts', () => {
    act(() => root.render(<SplitText id="once" parts={['Hi there']} />))
    expect(container.querySelector('.split')!.className).toBe('split')
    act(() => root.render(<></>))
    act(() => root.render(<SplitText id="once" parts={['Hi there']} />))
    expect(container.querySelector('.split')!.className).toBe('split split-static')
  })
})

describe('graphemes', () => {
  it('keeps combined letters together', () => {
    expect(graphemes('நீ')).toHaveLength(1)
    expect(graphemes('abc')).toEqual(['a', 'b', 'c'])
  })
})
