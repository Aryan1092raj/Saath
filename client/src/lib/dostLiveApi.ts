import { request } from './api'
import { tzMinutes } from './familyApi'

export interface CheckedLine {
  /** Set when the line was not in the person's own language. */
  translation: string | null
  /** Helplines in the person's language, when what they said sounds dangerous. */
  crisis: string | null
}

export const dostLiveApi = {
  /** What Dost may know before she says hello: the week, the plan and earlier notes, as text for her prompt. */
  card: async () => (await request<{ card: string }>(`/dost-live/card?tz=${tzMinutes()}`)).card,

  /** After the call: the server keeps up to three facts from what the person said. */
  keepNotes: (lines: { role: 'user' | 'dost'; text: string }[]) =>
    request<{ kept: string[] }>('/dost-live/notes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ lines: lines.slice(-200).map(({ role, text }) => ({ role, text: text.slice(0, 2000) })) }),
    }),

  /** Whether this server can put a live call through. An older or unset server says no. */
  enabled: () =>
    request<{ enabled: boolean }>('/dost-live').then(
      (r) => r.enabled,
      () => false,
    ),
  check: (role: 'user' | 'dost', text: string) =>
    request<CheckedLine>('/dost-live/line', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ role, text: text.slice(0, 2000) }),
    }),
}
