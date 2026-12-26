import { request, type Id, type User } from './api'

/** One message, already in the reader's language. `original` is set when it was written in another one. */
export interface ChatMessage {
  id: number
  sender_id: Id
  text: string
  language: string
  created_at: string
  original: { text: string; language: string } | null
}

export interface Chat {
  id: number
  name: string
  unread: number
  members: User[]
  last: ChatMessage | null
}

export interface ChatPage extends Chat {
  messages: ChatMessage[]
  more: boolean
}

const post = (body: unknown): RequestInit => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
})

export const chatApi = {
  list: async () => (await request<{ chats?: Chat[] }>('/chats')).chats ?? [],
  create: (name: string, memberIds: Id[]) => request<Chat>('/chats', post({ name, member_ids: memberIds })),
  read: (id: number, { after = 0, before = 0 } = {}) =>
    request<ChatPage>(`/chats/${id}?after=${after}&before=${before}`),
  /** `key` names the message: sending the same one again never posts it twice. */
  send: (id: number, text: string, key: string) =>
    request<ChatMessage>(`/chats/${id}/messages`, post({ text, client_key: key })),
  add: (id: number, memberIds: Id[]) => request<Chat>(`/chats/${id}/members`, post({ member_ids: memberIds })),
  leave: (id: number) => request<{ left: boolean }>(`/chats/${id}/leave`, { method: 'POST' }),
}

export const inviteApi = {
  mine: () => request<{ code: string; expires_at: string }>('/family-invite'),
  see: (code: string) => request<{ user: User }>(`/family-invite/${encodeURIComponent(code)}`),
  accept: (code: string) => request<{ user: User }>(`/family-invite/${encodeURIComponent(code)}`, { method: 'POST' }),
}

export function familyLink(code: string): string {
  const url = new URL('/', window.location.href)
  url.searchParams.set('family', code)
  return url.toString()
}

/** The code in a pasted family link, or in the code on its own. Null when it is neither. */
export function familyCode(pasted: string): string | null {
  const said = pasted.trim()
  const code = /[?&]family=([^&#\s]+)/.exec(said)?.[1] ?? said
  return /^[\w-]{10,40}$/.test(code) ? code : null
}
