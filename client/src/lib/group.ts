/**
 * Small helpers for group calls (up to eight people in one room).
 * Kept apart from the call screen so they are easy to test.
 */
import type { Id } from './api'

/** A person's colour in a call: you, the first other person, then members 3 to 8. */
export const TONES = ['you', 'them', 'm3', 'm4', 'm5', 'm6', 'm7', 'm8'] as const
export type Tone = (typeof TONES)[number]

const OTHER_TONES = TONES.slice(1)

const same = (a: Id | null | undefined, b: Id | null | undefined) => a != null && b != null && String(a) === String(b)

/**
 * The tone for `id`, given everyone in join order. Colours follow the order people
 * joined, so they stay put when someone leaves and comes back.
 */
export function toneFor(order: Id[], me: Id, id: Id): Tone {
  if (same(id, me)) return 'you'
  const others = order.filter((x) => !same(x, me))
  const i = others.findIndex((x) => same(x, id))
  return OTHER_TONES[(i < 0 ? others.length : i) % OTHER_TONES.length]
}

/** "Nani", "Nani & Papa", "Nani, Papa & Didi". */
export function listNames(names: string[]): string {
  const clean = names.filter(Boolean)
  if (clean.length <= 1) return clean[0] ?? ''
  return `${clean.slice(0, -1).join(', ')} & ${clean[clean.length - 1]}`
}

/** Join order with any newly seen ids added at the end (never reordering who was there). */
export function mergeOrder(prev: string[], next: Id[]): string[] {
  const out = [...prev]
  for (const id of next) {
    const key = String(id)
    if (!out.includes(key)) out.push(key)
  }
  return out
}
