// @vitest-environment jsdom
import '../test/failOnConsole'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  dueReminder,
  elderApi,
  formatDays,
  markReminderDone,
  normaliseRing,
  normaliseSchedules,
  occurrencesNear,
  parseClock,
  reminderDone,
  setElderFetcher,
  type Schedule,
} from './elderApi'
import { easyCoverage, easyT, EASY_KEYS } from './easyI18n'
import { LANGUAGES } from './languages'
import { saveSession } from './session'

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

const nani = { id: 2, name: 'Kamala', language: 'ta-IN', voice_id: null }

function sched(over: Partial<Schedule> = {}): Schedule {
  return {
    id: 1,
    mine: true,
    withUser: { id: 2, name: 'Kamala', language: 'ta-IN', voice_id: null },
    displayName: 'Nani',
    weekdays: [6],
    time: '19:00',
    tzOffset: 330,
    note: null,
    nextAt: null,
    dueNow: false,
    missed: false,
    starters: [],
    ...over,
  }
}

// Sunday 27 Dec 2026, 19:00 IST = 13:30 UTC.
const SUNDAY_7PM = Date.UTC(2026, 11, 27, 13, 30)

beforeEach(() => {
  localStorage.clear()
  saveSession({ token: 't0k', user: { id: 1, name: 'Aryan', language: 'en-IN', voice_id: null } })
})
afterEach(() => setElderFetcher((...args) => fetch(...args)))

describe('reminder time math', () => {
  it('reads clocks', () => {
    expect(parseClock('19:00')).toBe(1140)
    expect(parseClock('7:05')).toBe(425)
    expect(parseClock('24:00')).toBeNull()
    expect(parseClock('7pm')).toBeNull()
  })

  it('finds the scheduled moment at the owner offset, across UTC midnight too', () => {
    expect(occurrencesNear(sched(), SUNDAY_7PM - 3 * 3600_000)).toContain(SUNDAY_7PM)
    // Monday 02:00 IST is Sunday 20:30 UTC.
    const monday2am = sched({ weekdays: [0], time: '02:00' })
    expect(occurrencesNear(monday2am, Date.UTC(2026, 11, 27, 20, 0))).toContain(Date.UTC(2026, 11, 27, 20, 30))
    expect(occurrencesNear(sched({ weekdays: [] }), SUNDAY_7PM)).toEqual([])
  })

  it('is due from five minutes before to five minutes after', () => {
    const list = [sched()]
    expect(dueReminder(list, SUNDAY_7PM - 6 * 60_000)).toBeNull()
    expect(dueReminder(list, SUNDAY_7PM - 5 * 60_000)?.at).toBe(SUNDAY_7PM)
    expect(dueReminder(list, SUNDAY_7PM + 4 * 60_000)?.key).toBe(`1@${SUNDAY_7PM}`)
    expect(dueReminder(list, SUNDAY_7PM + 6 * 60_000)).toBeNull()
    // Saturday at the same time is not a Sunday plan.
    expect(dueReminder(list, SUNDAY_7PM - 86_400_000)).toBeNull()
  })

  it('picks the closest of two plans', () => {
    const a = sched({ id: 1, time: '19:00' })
    const b = sched({ id: 2, time: '19:05' })
    expect(dueReminder([a, b], SUNDAY_7PM + 4 * 60_000)?.schedule.id).toBe(2)
  })

  it('remembers dismissed reminders', () => {
    expect(reminderDone('1@5')).toBe(false)
    markReminderDone('1@5')
    markReminderDone('1@5')
    expect(reminderDone('1@5')).toBe(true)
    expect(JSON.parse(localStorage.getItem('saath.reminders.done') ?? '[]')).toEqual(['1@5'])
  })

  it('formats days', () => {
    expect(formatDays([6, 0])).toBe('Mon, Sun')
    expect(formatDays([0, 1, 2, 3, 4, 5, 6])).toBe('Every day')
  })
})

describe('normalisers', () => {
  it('keeps good plans and drops broken ones', () => {
    const out = normaliseSchedules({
      schedules: [
        { id: 4, mine: true, with_user: nani, display_name: 'Nani', weekdays: [6, 9], time: '19:00', tz_offset: 330,
          next_at: '2026-12-27T13:30:00+00:00', due_now: false, missed: true, starters: ['Knee?', 3] },
        { id: 5, with_user: null, time: '19:00' },
      ],
      shared: [],
      next: null,
    })
    expect(out.schedules).toHaveLength(1)
    expect(out.schedules[0]).toMatchObject({ id: 4, displayName: 'Nani', weekdays: [6], missed: true, starters: ['Knee?'] })
    expect(out.next).toBeNull()
  })

  it('reads rings', () => {
    expect(normaliseRing({ id: 1, status: 'ringing', room_code: 'ABC234', caller: nani, display_name: '', seconds_left: 40 }))
      .toMatchObject({ id: 1, displayName: 'Kamala', secondsLeft: 40 })
    expect(normaliseRing({ id: 1, status: 'odd', room_code: 'X' })).toBeNull()
  })
})

describe('endpoints', () => {
  it('sends the plan, the session token and the right shape', async () => {
    const fetcher = vi.fn(async () =>
      json(201, { id: 9, with_user: nani, weekdays: [6], time: '19:00', tz_offset: 330, mine: true }),
    )
    setElderFetcher(fetcher as unknown as typeof fetch)
    const out = await elderApi.createSchedule(1, { withUserId: 2, weekdays: [6], time: '19:00', tzOffset: 330, note: 'Knee' })
    expect(out.id).toBe(9)
    const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('/api/users/1/schedules')
    expect(init.method).toBe('POST')
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer t0k')
    expect(JSON.parse(String(init.body))).toEqual({ with_user_id: 2, weekdays: [6], time: '19:00', tz_offset: 330, note: 'Knee' })
  })

  it('turns errors into friendly ones and keeps only ringing rings', async () => {
    setElderFetcher((async () => json(403, { error: { code: 'not_family', message: 'Call them once first' } })) as unknown as typeof fetch)
    await expect(elderApi.ring(2, 'ABC234')).rejects.toMatchObject({ friendly: 'Call them once first' })
    setElderFetcher((async () =>
      json(200, { rings: [{ id: 1, status: 'ringing', room_code: 'ABC234', caller: nani }, { id: 2, status: 'missed', room_code: 'X' }] })) as unknown as typeof fetch)
    expect((await elderApi.incoming(1)).map((r) => r.id)).toEqual([1])
  })

  it('downloads the calendar file with the token', async () => {
    const fetcher = vi.fn(async () => new Response('BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n', { status: 200 }))
    setElderFetcher(fetcher as unknown as typeof fetch)
    const blob = await elderApi.calendarFile(1, 4)
    expect(blob.type).toBe('text/calendar')
    expect(await blob.text()).toContain('BEGIN:VCALENDAR')
    const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('/api/users/1/schedules/4/calendar.ics')
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer t0k')
  })

  it('easy mode PATCH returns the saved value', async () => {
    const fetcher = vi.fn(async () => json(200, { id: 1, easy_mode: true }))
    setElderFetcher(fetcher as unknown as typeof fetch)
    expect(await elderApi.setEasyMode(1, true)).toBe(true)
    const [, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit]
    expect(init.method).toBe('PATCH')
    expect(JSON.parse(String(init.body))).toEqual({ easy_mode: true })
  })
})

describe('easy words', () => {
  it('every language has every phrase, in its own script', () => {
    const coverage = easyCoverage()
    for (const l of LANGUAGES) expect(coverage[l.code], l.code).toBe(EASY_KEYS.length)
    for (const l of LANGUAGES.filter((x) => x.code !== 'en-IN')) {
      for (const key of EASY_KEYS) {
        const text = easyT(l.code, key, { name: 'X' })
        // Native script: more than half the letters are outside ASCII.
        const letters = text.replace(/[\s\d{}.,?!…:;'"()X-]/g, '')
        const native = letters.replace(/[\x00-\x7f]/g, '')
        expect(native.length, `${l.code} ${key}`).toBeGreaterThan(letters.length / 2)
      }
    }
  })

  it('fills in the name and falls back to English', () => {
    expect(easyT('hi-IN', 'call', { name: 'Aryan' })).toBe('Aryan को कॉल करें')
    expect(easyT('xx-XX', 'call', { name: 'Aryan' })).toBe('Call Aryan')
    expect(easyT(null, 'answer')).toBe('Answer')
  })
})
