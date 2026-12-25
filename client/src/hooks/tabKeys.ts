import type { KeyboardEvent } from 'react'

/**
 * Arrow keys for a row of tabs (WAI-ARIA tabs pattern, automatic activation):
 * Left/Right move to the previous/next tab and select it, Home/End jump to the ends.
 * Disabled tabs are skipped. Put it on the element with role="tablist".
 */
export function onTabListKey(e: KeyboardEvent<HTMLElement>): void {
  const keys = ['ArrowLeft', 'ArrowRight', 'Home', 'End']
  if (!keys.includes(e.key)) return
  const tabs = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')).filter((t) => !t.disabled)
  if (tabs.length === 0) return
  const at = tabs.indexOf(document.activeElement as HTMLButtonElement)
  let next = at
  if (e.key === 'Home') next = 0
  else if (e.key === 'End') next = tabs.length - 1
  else if (e.key === 'ArrowRight') next = at < 0 ? 0 : (at + 1) % tabs.length
  else next = at < 0 ? tabs.length - 1 : (at - 1 + tabs.length) % tabs.length
  e.preventDefault()
  tabs[next].focus()
  tabs[next].click()
}
