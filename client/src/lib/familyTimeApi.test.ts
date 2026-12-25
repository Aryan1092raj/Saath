import { describe, expect, it } from 'vitest'
import { dayAt, dayKey, formatSlot, freeLabel, layoutSlots } from './familyTimeApi'

const halfHours = (from: string, n: number) =>
  Array.from({ length: n }, (_, i) => new Date(Date.parse(from) + i * 30 * 60_000).toISOString())

const keys = (g: ReturnType<typeof layoutSlots>) => ({ days: g.days.map((d) => d.key), times: g.times.map((t) => t.key) })

describe('layoutSlots', () => {
  // 18:00 to 20:00 on 26 and 27 December in India.
  const slots = [...halfHours('2026-12-26T12:30:00Z', 4), ...halfHours('2026-12-27T12:30:00Z', 4)]

  it('shows the same moments at each viewer’s own times', () => {
    expect(keys(layoutSlots(slots, 'Asia/Kolkata'))).toEqual({
      days: ['2026-12-26', '2026-12-27'], times: ['18:00', '18:30', '19:00', '19:30'],
    })
    const ny = layoutSlots(slots, 'America/New_York')
    expect(keys(ny)).toEqual({ days: ['2026-12-26', '2026-12-27'], times: ['07:30', '08:00', '08:30', '09:00'] })
    expect(ny.slots[0]).toEqual([slots[0], slots[4]])
  })

  it('splits a day that crosses midnight for the viewer, leaving blanks', () => {
    // The two hours before midnight in New York and the two after.
    const g = layoutSlots(halfHours('2026-12-27T04:00:00Z', 4), 'America/New_York')
    expect(keys(g)).toEqual({ days: ['2026-12-26', '2026-12-27'], times: ['00:00', '00:30', '23:00', '23:30'] })
    expect(g.slots.map((r) => r.map((s) => s !== null))).toEqual([[false, true], [false, true], [true, false], [true, false]])
    expect(g.times.map((t) => t.gap)).toEqual([false, false, true, false])
  })

  it('keeps both slots when the clocks go back', () => {
    const g = layoutSlots(halfHours('2026-11-01T05:00:00Z', 4), 'America/New_York')
    expect(keys(g).times).toEqual(['01:00', '01:30', '01:00 again', '01:30 again'])
    expect(g.slots.flat()).toEqual(halfHours('2026-11-01T05:00:00Z', 4))
  })
})

it('writes a slot in the zone it is asked for', () => {
  expect(formatSlot('2026-12-26T20:00:00Z', 'Asia/Kolkata')).toMatch(/27/)
  expect(formatSlot('2026-12-26T20:00:00Z', 'America/New_York')).toMatch(/26/)
})

it('keeps a picked day the same in any zone', () => {
  expect(dayKey(dayAt('2026-12-26'))).toBe('2026-12-26')
})

it('says how many are free', () => {
  expect([freeLabel(5, 5), freeLabel(4, 5), freeLabel(1, 5)]).toEqual(['Everyone is free', '4 of 5 are free', '1 of 5 is free'])
})
