import { request, type Id } from './api'
import { tzMinutes } from './familyApi'

export type AssistantPage =
  | 'home' | 'family' | 'history' | 'notes' | 'letters' | 'care' | 'wishes' | 'memory-book'
  | 'chats' | 'schedules' | 'family-time' | 'settings' | 'guide' | 'faq'

interface About {
  person_id: Id
  name: string
}

/** What the assistant wants to do. The server only sends people from the user's own family list. */
export type AssistantAction =
  | { type: 'open_page'; page: AssistantPage }
  | { type: 'call_companion' }
  | ({ type: 'call_person' } & About)
  | ({ type: 'write_letter'; text: string } & About)
  | ({ type: 'send_note'; text: string } & About)
  | ({ type: 'plan_call'; weekdays: number[]; time: string } & About)

export interface Said {
  role: 'user' | 'assistant'
  content: string
}

export interface AssistantAnswer {
  heard: string
  reply: string
  action: AssistantAction | null
  provider: string
}

export const assistantApi = {
  enabled: async () => (await request<{ enabled: boolean }>('/assistant')).enabled,

  ask: (said: string | Blob, history: Said[]) => {
    const form = new FormData()
    if (typeof said === 'string') form.append('text', said)
    else form.append('audio', said, 'request.wav')
    form.append('tz', String(tzMinutes()))
    form.append('history', JSON.stringify(history.slice(-6)))
    return request<AssistantAnswer>('/assistant', { method: 'POST', body: form })
  },
}
