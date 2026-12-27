/** What Ask Saath, Dost and the person's Cowork agent share about them (backend/app/routes/shared_memory.py). */
import type { Id } from './api'
import { request, send } from './elderApi'

export interface PlanItem {
  /** YYYY-MM-DD */
  date: string
  text: string
}

export interface WeekPlan {
  summary: string
  items: PlanItem[]
}

export interface MemoryNote {
  id: number
  source: 'ask' | 'dost'
  text: string
}

const base = (userId: Id) => `/users/${encodeURIComponent(String(userId))}/shared-memory`

export const memoryApi = {
  get: (userId: Id) => request<{ plan: WeekPlan | null; notes: MemoryNote[] }>(base(userId)),
  removePlan: (userId: Id) => request<{ removed: number }>(`${base(userId)}/plan`, send('DELETE')),
  forget: (userId: Id, noteId: number) => request<{ removed: number }>(`${base(userId)}/notes/${noteId}`, send('DELETE')),
}
