// @vitest-environment jsdom
import '../test/failOnConsole'
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { onTabListKey } from './tabKeys'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root

function Tabs({ disabled = [] as string[] }) {
  const [tab, setTab] = useState('a')
  return (
    <div role="tablist" onKeyDown={onTabListKey}>
      {['a', 'b', 'c'].map((t) => (
        <button key={t} type="button" role="tab" aria-selected={tab === t} tabIndex={tab === t ? 0 : -1} disabled={disabled.includes(t)} onClick={() => setTab(t)}>
          {t}
        </button>
      ))}
    </div>
  )
}

const tabs = () => Array.from(container.querySelectorAll<HTMLButtonElement>('[role="tab"]'))
const selected = () => tabs().find((t) => t.getAttribute('aria-selected') === 'true')?.textContent
const press = (key: string) =>
  act(async () => {
    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }))
  })

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

it('moves and selects with the arrow keys, Home and End, wrapping round', async () => {
  await act(async () => root.render(<Tabs />))
  tabs()[0].focus()
  await press('ArrowRight')
  expect(selected()).toBe('b')
  expect(document.activeElement).toBe(tabs()[1])
  await press('End')
  expect(selected()).toBe('c')
  await press('ArrowRight')
  expect(selected()).toBe('a')
  await press('ArrowLeft')
  expect(selected()).toBe('c')
  await press('Home')
  expect(selected()).toBe('a')
})

it('skips disabled tabs', async () => {
  await act(async () => root.render(<Tabs disabled={['b']} />))
  tabs()[0].focus()
  await press('ArrowRight')
  expect(selected()).toBe('c')
})
