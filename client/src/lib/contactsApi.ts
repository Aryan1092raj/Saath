import { chatApi, type Chat } from './chatApi'
import { ApiError, request, type Id, type User } from './api'
import type { FamilyMember } from './familyApi'

export type ContactPerson = Pick<User, 'id' | 'name' | 'language'>
/** `asked_you`: they sent a request first, so saving them connects you both at once. */
export type LinkState = 'new' | 'waiting' | 'asked_you' | 'saved'
export interface SeenLink {
  user: ContactPerson
  state: LinkState
}
export interface ContactRequests {
  incoming: ContactPerson[]
  outgoing: ContactPerson[]
}

/** A dead link says so in the server's words; the usual 404 text talks about a call code. */
export async function linkCheck<T>(asked: Promise<T>): Promise<T> {
  try {
    return await asked
  } catch (err) {
    throw err instanceof ApiError && err.code === 'not_found' && err.serverMessage ? new Error(err.serverMessage) : err
  }
}

const path = (code: string) => `/contact-link/${encodeURIComponent(code)}`

export const contactsApi = {
  myLink: async () => (await request<{ code: string }>('/contact-link')).code,
  newLink: async () => (await request<{ code: string }>('/contact-link', { method: 'POST' })).code,
  see: (code: string) => linkCheck(request<SeenLink>(path(code))),
  ask: (code: string, nickname: string) =>
    linkCheck(
      request<SeenLink>(path(code), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ nickname: nickname || null }),
      }),
    ),
  requests: async (): Promise<ContactRequests> => {
    const r = await request<Partial<ContactRequests>>('/contact-requests')
    return { incoming: r.incoming ?? [], outgoing: r.outgoing ?? [] }
  },
  answer: (fromId: Id, accept: boolean) =>
    request<{ accepted: boolean }>(`/contact-requests/${fromId}/${accept ? 'accept' : 'decline'}`, { method: 'POST' }),
  cancel: (toId: Id) => request<{ cancelled: boolean }>(`/contact-requests/${toId}`, { method: 'DELETE' }),
  remove: (id: Id) => request<{ removed: boolean }>(`/contacts/${id}`, { method: 'DELETE' }),
}

/** A person's link for anyone (their code), or a private one for someone who has them saved (their id). */
export function contactLink(target: string): string {
  const url = new URL('/', window.location.href)
  url.searchParams.set('contact', target)
  return url.toString()
}

/** The code or the saved contact's id in a link, or on its own. Null when it is neither. */
export function contactTarget(pasted: string): string | null {
  const said = pasted.trim()
  const target = /[?&]contact=([^&#\s]+)/.exec(said)?.[1] ?? said
  return /^([\w-]{10,40}|\d{1,9})$/.test(target) ? target : null
}

export const isSavedId = (target: string): boolean => /^\d{1,9}$/.test(target)

/** A to Z by what you call them, narrowed to a name that contains the search. */
export function findContacts(family: FamilyMember[], search: string): FamilyMember[] {
  const want = search.trim().toLocaleLowerCase()
  return family
    .filter((m) => `${m.displayName}\n${m.user.name}`.toLocaleLowerCase().includes(want))
    .sort((a, b) => a.displayName.localeCompare(b.displayName))
}

const cardText = (s: string) => s.replace(/[\\;,]/g, '\\$&').replace(/\r?\n/g, '\\n')

/** A phone contact. Its link opens Saath on this person, and only for someone who has them saved. */
export function phoneContact(m: FamilyMember): string {
  const name = cardText(m.displayName)
  const link = contactLink(String(m.user.id))
  return ['BEGIN:VCARD', 'VERSION:3.0', `N:;${name};;;`, `FN:${name}`, `URL:${link}`, 'END:VCARD', ''].join('\r\n')
}

/** The chat that is only you and them, made the first time. Its name is shared, so it uses real names. */
export async function chatWith(user: User, other: User): Promise<Chat> {
  const only = new Set([String(user.id), String(other.id)])
  const found = (await chatApi.list()).find((c) => c.members.length === 2 && c.members.every((p) => only.has(String(p.id))))
  return found ?? chatApi.create(`${user.name} & ${other.name}`.slice(0, 40), [other.id])
}
