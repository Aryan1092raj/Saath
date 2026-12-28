// @vitest-environment jsdom
import '../test/failOnConsole'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Tour } from './Tour'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let page: HTMLDivElement
let container: HTMLDivElement
let root: Root
const onDone = vi.fn()
const onGo = vi.fn()

function render(home: string) {
  page.innerHTML = home
  act(() => root.render(<Tour onGo={onGo} onDone={onDone} />))
}

const card = () => container.querySelector('[role="dialog"]') as HTMLElement
const press = (key: string) =>
  act(() => void document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })))
const click = (text: string) =>
  act(() => Array.from(container.querySelectorAll('button')).find((b) => b.textContent === text)!.click())

beforeEach(() => {
  onDone.mockClear()
  onGo.mockClear()
  window.matchMedia = vi.fn().mockReturnValue({ matches: false }) as unknown as typeof window.matchMedia
  Element.prototype.scrollIntoView = vi.fn()
  // jsdom has no layout: everything counts as visible except what is marked hidden.
  vi.spyOn(Element.prototype, 'getClientRects').mockImplementation(function (this: Element) {
    return (this.hasAttribute('hidden') ? [] : [{}]) as unknown as DOMRectList
  })
  page = document.body.appendChild(document.createElement('div'))
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  page.remove()
  container.remove()
  vi.restoreAllMocks()
})

it('moves through Home and the other pages, skipping missing and hidden targets', () => {
  render('<div class="call-start"></div><div class="next-call" hidden></div><button class="assistant-open"></button>')
  expect(card().textContent).toContain('1 of 6')
  expect(card().textContent).toContain('Start a call')
  expect(document.activeElement).toBe(card())
  for (let i = 0; i < 3; i++) click('Next')
  expect(card().textContent).toContain('Plan a call')
  expect(card().textContent).toContain('Open Plan, then Find a time')
  click('Next')
  click('Next')
  expect(onGo.mock.calls.flat()).toEqual(['family', 'history', 'family-time', 'settings', 'home'])
  expect(card().textContent).toContain('6 of 6')
  expect(card().textContent).toContain('Ask Saath')
  expect(document.activeElement).toBe(card())
  press('ArrowLeft')
  expect(card().textContent).toContain('5 of 6')
  press('ArrowRight')
  expect(onDone).not.toHaveBeenCalled()
  click('Done')
  expect(onDone).toHaveBeenCalledOnce()
})

it('skips on Escape and gives focus back', () => {
  page.innerHTML = '<button class="assistant-open"></button>'
  const before = page.querySelector('button')!
  before.focus()
  act(() => root.render(<Tour onGo={onGo} onDone={onDone} />))
  press('Escape')
  expect(onDone).toHaveBeenCalledOnce()
  act(() => root.render(null))
  expect(document.activeElement).toBe(before)
})

it('ends at once when there is nothing to show', () => {
  render('')
  expect(onDone).toHaveBeenCalledOnce()
  expect(card()).toBeNull()
})
