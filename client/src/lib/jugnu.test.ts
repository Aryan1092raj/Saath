import { expect, it, vi } from 'vitest'
import { jugnuOpen } from './jugnu'

it('opens the page at once when Jugnu is not on the screen', () => {
  const open = vi.fn()
  jugnuOpen('[data-nav="settings"]', open)
  expect(open).toHaveBeenCalledTimes(1)
})
