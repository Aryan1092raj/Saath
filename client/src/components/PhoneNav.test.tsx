import { expect, it } from 'vitest'
import { shouldShowPhoneNav } from './PhoneNav'

const ready = {
  inApp: true,
  inCall: false,
  dostLive: false,
  easy: false,
  incomingRing: false,
  outgoingRing: false,
  keyboardOpen: false,
}

it('shows for signed-in standard screens and hides for each blocking state', () => {
  expect(shouldShowPhoneNav(ready)).toBe(true)
  for (const state of [
    { inApp: false },
    { inCall: true },
    { dostLive: true },
    { easy: true },
    { incomingRing: true },
    { outgoingRing: true },
    { keyboardOpen: true },
  ]) {
    expect(shouldShowPhoneNav({ ...ready, ...state })).toBe(false)
  }
})
