// @vitest-environment jsdom
import { afterEach, expect, it } from 'vitest'
import { setFetcher } from './api'
import { chatWith, contactLink, contactTarget, findContacts, phoneContact } from './contactsApi'
import type { FamilyMember } from './familyApi'

const person = (id: number, name: string, nickname: string | null = null) =>
  ({ user: { id, name, language: 'hi-IN', voice_id: null }, nickname, displayName: nickname ?? name }) as FamilyMember

afterEach(() => setFetcher(null as never))

it('reads a link, a code or a saved id, and nothing else', () => {
  expect(contactTarget(` ${contactLink('abcdefghij12')} `)).toBe('abcdefghij12')
  expect(contactTarget('abcdefghij12')).toBe('abcdefghij12')
  expect(contactTarget(contactLink('42'))).toBe('42')
  for (const bad of ['', 'hello', 'https://saath.test/?family=abcdefghij12']) expect(contactTarget(bad)).toBeNull()
})

it('sorts by what you call them and searches both names', () => {
  const all = [person(1, 'Ravi', 'Papa'), person(2, 'Asha')]
  expect(findContacts(all, '').map((m) => m.displayName)).toEqual(['Asha', 'Papa'])
  expect(findContacts(all, ' ravi').map((m) => m.displayName)).toEqual(['Papa'])
})

it('writes a phone contact that a comma or a new line cannot break', () => {
  const card = phoneContact(person(7, 'Rao, Sita; Aunty\nEND:VCARD')).split('\r\n')
  expect(card).toHaveLength(7)
  expect(card[3]).toBe('FN:Rao\\, Sita\\; Aunty\\nEND:VCARD')
  expect(card[4]).toBe(`URL:${contactLink('7')}`)
})

it('reuses the chat that is only the two of you, and never puts a nickname in a new one', async () => {
  const [me, papa, nani] = [person(1, 'Asha').user, person(2, 'Ravi', 'Papa').user, person(3, 'Nani').user]
  const sent: unknown[] = []
  const chats = [{ id: 5, members: [me, papa, nani] }, { id: 6, members: [me, papa] }]
  setFetcher(async (_url, init) => {
    if (init?.method === 'POST') sent.push(JSON.parse(String(init.body)))
    return new Response(JSON.stringify(init?.method === 'POST' ? { id: 9 } : { chats }), { status: 200 })
  })
  expect((await chatWith(me, papa)).id).toBe(6)
  expect((await chatWith(me, nani)).id).toBe(9)
  expect(sent).toEqual([{ name: 'Asha & Nani', member_ids: [3] }])
})
