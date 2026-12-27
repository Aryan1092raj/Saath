// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { useAwake } from './useAwake'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function Awake({ on }: { on: boolean }) {
  useAwake(on)
  return null
}

it('holds the screen for an active call and releases it when the call ends', async () => {
  const release = vi.fn(async () => {})
  const request = vi.fn(async () => ({ release }))
  Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: { request } })
  const container = document.createElement('div')
  const root: Root = createRoot(container)
  await act(async () => root.render(<Awake on />))
  expect(request).toHaveBeenCalledWith('screen')
  await act(async () => root.render(<Awake on={false} />))
  expect(release).toHaveBeenCalledOnce()
  act(() => root.unmount())
  container.remove()
  Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: undefined })
})
