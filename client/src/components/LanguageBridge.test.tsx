// @vitest-environment jsdom
import '../test/failOnConsole'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LanguageBridge, alongRibbon } from './LanguageBridge'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root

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

const actions = { you: 'Send your line', them: 'Hear the reply' }

describe('language bridge interaction (fallback)', () => {
  it('makes each orb a named button that sends a wave from its side', () => {
    const onPlay = vi.fn()
    act(() => root.render(<LanguageBridge left="English" right="Tamil" actions={actions} onPlay={onPlay} />))
    const you = container.querySelector<HTMLButtonElement>('button.bridge-hit.you')!
    const them = container.querySelector<HTMLButtonElement>('button.bridge-hit.them')!
    expect(you.getAttribute('aria-label')).toBe('Send your line')
    expect(them.getAttribute('aria-label')).toBe('Hear the reply')
    act(() => you.click())
    expect(onPlay).toHaveBeenLastCalledWith('you')
    expect(container.querySelector('.bridge-fallback')!.getAttribute('data-wave')).toBe('you')
    expect(container.querySelector('.bridge-dot.you.pulse')).not.toBeNull()
    act(() => them.click())
    expect(onPlay).toHaveBeenLastCalledWith('them')
    expect(container.querySelector('.bridge-fallback')!.getAttribute('data-wave')).toBe('them')
  })

  it('ignores the click that ends a drag', () => {
    const onPlay = vi.fn()
    act(() => root.render(<LanguageBridge left="a" right="b" actions={actions} onPlay={onPlay} />))
    const stage = container.querySelector('.bridge-stage')!
    const you = container.querySelector<HTMLButtonElement>('button.bridge-hit.you')!
    const ev = (type: string, x: number) =>
      new PointerEvent(type, { bubbles: true, clientX: x, clientY: 50, pointerId: 3, pointerType: 'mouse', button: 0 })
    act(() => {
      you.dispatchEvent(ev('pointerdown', 50))
      you.dispatchEvent(ev('pointermove', 120))
      stage.dispatchEvent(ev('pointerup', 120))
    })
    act(() => you.click())
    expect(onPlay).not.toHaveBeenCalled()
    act(() => you.click()) // a plain click afterwards works again
    expect(onPlay).toHaveBeenCalledWith('you')
  })

  it('is a focusable group with keyboard turning when there are no orb buttons', () => {
    act(() => root.render(<LanguageBridge left="a" right="b" />))
    const stage = container.querySelector<HTMLElement>('.bridge-stage')!
    expect(stage.getAttribute('role')).toBe('group')
    expect(stage.tabIndex).toBe(0)
    expect(container.querySelector('.bridge-hit')).toBeNull()
    act(() => {
      stage.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }))
    })
    expect(stage.style.getPropertyValue('--orbit-yaw')).not.toBe('')
  })

  it('numbers ribbon dots from your end to theirs', () => {
    expect(alongRibbon(83)).toBe(0)
    expect(alongRibbon(237)).toBe(1)
    expect(alongRibbon(160)).toBe(0.5)
    expect(alongRibbon(0)).toBe(0)
  })
})
