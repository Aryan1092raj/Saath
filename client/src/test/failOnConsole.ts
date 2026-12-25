/**
 * Imported first by every test file: any console.error or console.warn during a test
 * fails that test (React key warnings, act() warnings, controlled/uncontrolled inputs…).
 * A test that expects a message calls `allowConsole(/pattern/)` before it happens.
 */
import { afterEach, beforeEach, expect } from 'vitest'

type Level = 'error' | 'warn'

const seen: { level: Level; text: string }[] = []
let allowed: RegExp[] = []
const original = { error: console.error, warn: console.warn }

function format(args: unknown[]): string {
  return args
    .map((a) => (a instanceof Error ? `${a.name}: ${a.message}` : typeof a === 'string' ? a : safeJson(a)))
    .join(' ')
}

function safeJson(v: unknown): string {
  try {
    return JSON.stringify(v)
  } catch {
    return String(v)
  }
}

/** Lets messages matching `pattern` through for the rest of the current test. */
export function allowConsole(pattern: RegExp): void {
  allowed.push(pattern)
}

for (const level of ['error', 'warn'] as Level[]) {
  console[level] = (...args: unknown[]) => {
    const text = format(args)
    if (allowed.some((re) => re.test(text))) return
    seen.push({ level, text })
    original[level](...args)
  }
}

beforeEach(() => {
  seen.length = 0
  allowed = []
})

afterEach(() => {
  const found = seen.splice(0)
  allowed = []
  expect(found.map((m) => `console.${m.level}: ${m.text.slice(0, 300)}`), 'unexpected console output').toEqual([])
})
