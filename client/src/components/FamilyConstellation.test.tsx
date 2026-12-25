// @vitest-environment jsdom
import '../test/failOnConsole'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FamilyConstellation, careLine, lastCallLine, stepHighlight } from './FamilyConstellation'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root

const people = (n: number) => Array.from({ length: n }, (_, i) => ({ id: String(i + 1), name: ['Nani', 'Papa', 'Asha'][i % 3] }))

beforeEach(() => {
  window.matchMedia = vi.fn().mockReturnValue({ matches: false }) as unknown as typeof window.matchMedia
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

describe('family constellation fallback', () => {
  it('shows just you inside an empty orbit when there is no family yet', () => {
    act(() => root.render(<FamilyConstellation members={[]} />))
    expect(container.querySelector('.constellation-fallback.alone')).not.toBeNull()
    expect(container.querySelector('.cst-ring')).not.toBeNull()
    expect(container.querySelectorAll('.cst-member')).toHaveLength(0)
  })

  it('draws one orb and one thread per member, with initials', () => {
    act(() => root.render(<FamilyConstellation members={people(3)} />))
    const members = container.querySelectorAll('.cst-member')
    expect(members).toHaveLength(3)
    expect(container.querySelectorAll('.cst-thread')).toHaveLength(3)
    expect(members[0].textContent).toBe('N')
  })

  it('caps at eight and shows the rest as +N', () => {
    act(() => root.render(<FamilyConstellation members={people(11)} />))
    expect(container.querySelectorAll('.cst-member')).toHaveLength(8)
    expect(container.querySelector('.constellation-more')?.textContent).toBe('+3')
  })

  it('reports hover and tap by member id and lights the highlighted one', () => {
    const onHighlight = vi.fn()
    const onPick = vi.fn()
    act(() =>
      root.render(<FamilyConstellation members={people(3)} highlightId="2" onHighlight={onHighlight} onPick={onPick} />),
    )
    const members = container.querySelectorAll('.cst-member')
    expect(members[1].classList.contains('hi')).toBe(true)
    act(() => {
      members[2].dispatchEvent(new PointerEvent('pointerover', { bubbles: true }))
    })
    expect(onHighlight).toHaveBeenLastCalledWith('3')
    act(() => {
      members[2].dispatchEvent(new PointerEvent('pointerout', { bubbles: true }))
    })
    expect(onHighlight).toHaveBeenLastCalledWith(null)
    act(() => {
      members[0].dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(onPick).toHaveBeenCalledWith('1')
  })

  it('shows a tooltip with the name and last call for the lit member', () => {
    const members = [
      { id: '1', name: 'Nani', daysSince: 3 },
      { id: '2', name: 'Papa', daysSince: null },
    ]
    act(() => root.render(<FamilyConstellation members={members} highlightId="1" />))
    const tip = container.querySelector('.cst-tip')!
    expect(tip.textContent).toContain('Nani')
    expect(tip.textContent).toContain('Last call 3 days ago')
    act(() => root.render(<FamilyConstellation members={members} highlightId="2" />))
    expect(container.querySelector('.cst-tip')!.textContent).toContain('No calls yet')
    act(() => root.render(<FamilyConstellation members={members} highlightId={null} />))
    expect(container.querySelector('.cst-tip')).toBeNull()
  })

  it('moves between people with Up/Down, picks with Enter and clears with Escape', () => {
    const onHighlight = vi.fn()
    const onPick = vi.fn()
    const key = (k: string) =>
      act(() => {
        container.querySelector('.constellation')!.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }))
      })
    act(() => root.render(<FamilyConstellation members={people(3)} onHighlight={onHighlight} onPick={onPick} />))
    const box = container.querySelector<HTMLElement>('.constellation')!
    expect(box.tabIndex).toBe(0)
    expect(box.getAttribute('aria-label')).toContain('3 people')
    key('ArrowDown')
    expect(onHighlight).toHaveBeenLastCalledWith('1')
    key('ArrowUp')
    expect(onHighlight).toHaveBeenLastCalledWith('3')
    key('Enter')
    expect(onPick).not.toHaveBeenCalled() // nobody lit yet in this render
    act(() => root.render(<FamilyConstellation members={people(3)} highlightId="2" onHighlight={onHighlight} onPick={onPick} />))
    key('ArrowDown')
    expect(onHighlight).toHaveBeenLastCalledWith('3')
    key('Enter')
    expect(onPick).toHaveBeenCalledWith('2')
    key('Escape')
    expect(onHighlight).toHaveBeenLastCalledWith(null)
  })

  it('rings members with open care notes and says so in the tooltip', () => {
    const members = [
      { id: '1', name: 'Nani', daysSince: 3, care: 2 },
      { id: '2', name: 'Papa', daysSince: 1 },
    ]
    act(() => root.render(<FamilyConstellation members={members} highlightId="1" />))
    const orbs = container.querySelectorAll('.cst-member')
    expect(orbs[0].querySelector('.cst-care-ring')).not.toBeNull()
    expect(orbs[1].querySelector('.cst-care-ring')).toBeNull()
    expect(container.querySelector('.cst-tip')!.textContent).toContain('2 care notes')
    expect(careLine({ care: 1 })).toBe('1 care note')
    expect(careLine({ care: 0 })).toBe('')
    expect(careLine({})).toBe('')
  })

  it('words the tooltip line and wraps the arrow-key order', () => {
    expect(lastCallLine({ daysSince: undefined })).toBe('')
    expect(lastCallLine({ daysSince: null })).toBe('No calls yet')
    expect(lastCallLine({ daysSince: 0 })).toBe('Last call today')
    expect(lastCallLine({ daysSince: 1 })).toBe('Last call yesterday')
    expect(stepHighlight(-1, 3, 1)).toBe(0)
    expect(stepHighlight(-1, 3, -1)).toBe(2)
    expect(stepHighlight(2, 3, 1)).toBe(0)
    expect(stepHighlight(0, 3, -1)).toBe(2)
    expect(stepHighlight(0, 0, 1)).toBe(-1)
  })
})

