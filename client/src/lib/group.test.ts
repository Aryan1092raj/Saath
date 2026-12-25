import '../test/failOnConsole'
import { describe, expect, it } from 'vitest'
import { normaliseGroup } from './api'
import { listNames, mergeOrder, toneFor } from './group'
import { parseRoomEvent } from './ws'

describe('group call helpers', () => {
  it('gives each person a colour by join order', () => {
    const order = [1, 2, 3, 4]
    expect(order.map((id) => toneFor(order, 1, id))).toEqual(['you', 'them', 'm3', 'm4'])
    // Seen from Papa's side: he is "you", the others keep join order.
    expect(order.map((id) => toneFor(order, 3, id))).toEqual(['them', 'm3', 'you', 'm4'])
    expect(toneFor(['1', '2'], 1, 9)).toBe('m3')
    const eight = ['1', '2', '3', '4', '5', '6', '7', '8']
    expect(new Set(eight.map((id) => toneFor(eight, 1, id))).size).toBe(8)
  })

  it('lists names the way people say them', () => {
    expect(listNames([])).toBe('')
    expect(listNames(['Nani'])).toBe('Nani')
    expect(listNames(['Nani', 'Papa'])).toBe('Nani & Papa')
    expect(listNames(['Nani', 'Papa', 'Didi'])).toBe('Nani, Papa & Didi')
  })

  it('keeps the join order when new ids arrive', () => {
    expect(mergeOrder(['1', '2'], [3, 2, 1])).toEqual(['1', '2', '3'])
  })
})

describe('normaliseGroup', () => {
  it('reads members, seats and presence', () => {
    const room = normaliseGroup(
      {
        code: 'FAM234',
        users: [{ id: 1, name: 'Aryan', language: 'en-IN', voice_id: null }],
        members: [
          { user: { id: 1, name: 'Aryan', language: 'en-IN', voice_id: null }, role: 'host', active: true, joined_at: 'x' },
          { user: { id: 2, name: 'Nani', language: 'ta-IN', voice_id: 'v1' }, role: 'member', active: false, joined_at: 'y' },
          { user: { name: 'no id' } },
        ],
        max_members: 4,
        seats_left: 3,
        online: [1],
        turns: [],
      },
      'FAM234',
    )
    expect(room.members.map((m) => [m.user.name, m.role, m.active])).toEqual([
      ['Aryan', 'host', true],
      ['Nani', 'member', false],
    ])
    expect(room.members[1].user.voice_id).toBe('v1')
    expect(room.maxMembers).toBe(4)
    expect(room.seatsLeft).toBe(3)
    expect(room.online).toEqual(['1'])
  })

  it('falls back to users from a two-person server', () => {
    const room = normaliseGroup(
      { code: 'ABC123', users: [{ id: 1, name: 'A', language: 'hi-IN', voice_id: null }, { id: 2, name: 'B', language: 'ta-IN', voice_id: null }] },
      'ABC123',
    )
    expect(room.members.map((m) => m.role)).toEqual(['host', 'member'])
    expect(room.maxMembers).toBe(2)
    expect(room.seatsLeft).toBe(0)
    expect(room.online).toBeNull()
  })
})

describe('group socket events', () => {
  it('parses a seat change', () => {
    const e = parseRoomEvent(JSON.stringify({ type: 'members', action: 'left', user_id: 3, room: { members: [] } }))
    expect(e).toMatchObject({ type: 'members', action: 'left', userId: 3 })
  })

  it('parses a failed language', () => {
    const e = parseRoomEvent(
      JSON.stringify({
        type: 'error',
        kind: 'rendition',
        speaker_id: 1,
        user_id: 1,
        language: 'hi-IN',
        listener_ids: [3, 'x', null],
        error: { code: 'upstream_error', message: 'Translate is down' },
      }),
    )
    expect(e).toMatchObject({ type: 'rendition_error', speakerId: 1, language: 'hi-IN', listenerIds: [3, 'x'], message: 'Translate is down' })
  })
})
