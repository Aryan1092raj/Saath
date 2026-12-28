import { expect, it, vi } from 'vitest'
import { jugnuOpen } from './jugnu'

it('opens the page at once when Jugnu is not on the screen', () => {
  const open = vi.fn()
  jugnuOpen('[data-nav="settings"]', open)
  expect(open).toHaveBeenCalledTimes(1)
})

it.each(['wishes', 'care', 'memory-book', 'guide', 'faq'])('opens %s at once when no navigation target matches', (page) => {
  const open = vi.fn()
  jugnuOpen(`[data-nav="${page}"]`, open)
  expect(open).toHaveBeenCalledTimes(1)
})
