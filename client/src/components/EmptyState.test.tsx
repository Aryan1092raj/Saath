// @vitest-environment jsdom
import '../test/failOnConsole'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FamilyCircle } from './Family'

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

describe('empty family circle', () => {
  it('draws something, says what will show up, and offers the first call', () => {
    const onStart = vi.fn()
    act(() =>
      root.render(<FamilyCircle family={[]} busyId={null} onCall={vi.fn()} onRename={vi.fn()} onStart={onStart} />),
    )
    expect(container.querySelector('.empty-state .empty-art-family')).not.toBeNull()
    expect(container.textContent).toContain('Everyone you call shows up here')
    const btn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes('Make your first call'))!
    act(() => btn.click())
    expect(onStart).toHaveBeenCalled()
  })

  it('has no button when there is nothing to start', () => {
    act(() => root.render(<FamilyCircle family={[]} busyId={null} onCall={vi.fn()} onRename={vi.fn()} />))
    expect(container.querySelector('.empty-action')).toBeNull()
  })
})
