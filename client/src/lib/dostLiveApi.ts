import { request } from './api'

export interface CheckedLine {
  /** Set when the line was not in the person's own language. */
  translation: string | null
  /** Helplines in the person's language, when what they said sounds dangerous. */
  crisis: string | null
}

export const dostLiveApi = {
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
