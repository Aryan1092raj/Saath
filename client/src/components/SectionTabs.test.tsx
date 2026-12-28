// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { SectionTabs } from './FamilyTabs'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

it('keeps section navigation accessible and marks the current page', async () => {
  const host = document.createElement('div')
  const root = createRoot(host)
  const onSelect = vi.fn()
  await act(async () => root.render(<SectionTabs label="Family" items={[
    { key: 'family', label: 'People', current: false, onSelect },
    { key: 'care', label: 'Care', current: true, onSelect },
  ]} />))
  const nav = host.querySelector('nav')!
  expect(nav.getAttribute('aria-label')).toBe('Family')
  expect(host.querySelector('[data-nav="care"]')?.getAttribute('aria-current')).toBe('page')
  expect(host.querySelector('[data-nav="family"]')?.hasAttribute('aria-current')).toBe(false)
  await act(async () => root.unmount())
})
