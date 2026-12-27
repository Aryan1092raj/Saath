import { describe, expect, it } from 'vitest'
import type { Schedule } from './elderApi'
import { dayKey } from './familyTimeApi'
import { entriesByDay, monthDays, type Planned } from './planCalendar'
import type { Upcoming } from './wishesApi'

const none: Planned = { schedules: [], times: [], dates: [], plan: [] }

describe('monthDays', () => {
  it('covers the month in whole weeks from Monday', () => {
    const days = monthDays(2027, 1) // February 2027 starts on a Monday and has 28 days
    expect([days[0], days.at(-1), days.length]).toEqual(['2027-02-01', '2027-02-28', 28])
    const jan = monthDays(2027, 0)
    expect([jan[0], jan.at(-1), jan.length]).toEqual(['2026-12-28', '2027-01-31', 35])
  })
})

describe('entriesByDay', () => {
  it('repeats a weekly call on the day it falls here, not on its owner’s day', () => {
    const call = { weekdays: [6], time: '23:30', tzOffset: -600, displayName: 'Nani' } as Schedule
    const days = entriesByDay({ ...none, schedules: [call] }, '2027-01-04', '2027-01-17')
    // Sunday 3 and 10 January at 23:30, ten hours behind UTC. The 3rd falls on the 4th in UTC.
    const expected = ['2027-01-04T09:30:00Z', '2027-01-11T09:30:00Z'].map((t) => dayKey(new Date(t)))
    expect([...days.keys()]).toEqual(expected.filter((d) => d >= '2027-01-04'))
    expect(days.get(expected[1])![0].text).toContain('Call with Nani')
  })

  it('shows a festival once, all-day things first, and leaves out other days and open polls', () => {
    const pongal = (displayName: string) =>
      ({ kind: 'festival', label: 'Pongal', date: '2027-01-14', approximate: false, displayName }) as Upcoming
    const time = { title: 'Family call', chosen_slot: new Date(2027, 0, 14, 18).toISOString() }
    const days = entriesByDay(
      {
        schedules: [],
        times: [time, { title: 'Undecided', chosen_slot: null }] as Planned['times'],
        dates: [pongal('Nani'), pongal('Papa')],
        plan: [
          { date: '2027-01-14', text: 'Send Nani a wish' },
          { date: '2027-03-01', text: 'Too far' },
        ],
      },
      '2027-01-01',
      '2027-01-31',
    )
    expect([...days.keys()]).toEqual(['2027-01-14'])
    expect(days.get('2027-01-14')!.map((e) => e.kind)).toEqual(['date', 'plan', 'call'])
  })
})
