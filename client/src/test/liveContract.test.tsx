// @vitest-environment jsdom
/**
 * Renders every data screen against a real Saath backend and checks that nothing reads
 * a field the server doesn't send (no "undefined", "NaN", "[object Object]" on screen).
 * Skipped unless SAATH_LIVE_API points at a server filled by scripts/seed_demo.py, e.g.
 *   SARVAM_FAKE=1 SAATH_DB_PATH=/tmp/demo.db uvicorn app.main:app --port 8765   (in backend/)
 *   SAATH_LIVE_API=http://127.0.0.1:8765 npx vitest run src/test/liveContract.test.tsx
 */
import './failOnConsole'
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setFetcher, type User } from '../lib/api'
import { setFamilyFetcher } from '../lib/familyApi'
import { setCareFetcher } from '../lib/careApi'
import { setWishesFetcher } from '../lib/wishesApi'
import { setShareFetcher } from '../lib/shareApi'
import { Home } from '../screens/Home'
import { FamilyPage } from '../screens/FamilyPage'
import { History } from '../screens/History'
import { Notes } from '../screens/Notes'
import { Letters } from '../screens/Letters'
import { Care } from '../screens/Care'
import { Wishes } from '../screens/Wishes'
import { MemoryBook } from '../screens/MemoryBook'
import { Summary } from '../screens/Summary'
import { CallRoom, type EndedInfo } from '../screens/CallRoom'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

/** Node built-ins, loaded by name so the browser build's type check doesn't need Node's types. */
const nodeModule = <T,>(name: string) => import(/* @vite-ignore */ name) as Promise<T>

const base = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.SAATH_LIVE_API ?? ''
const live: typeof fetch = (input, init) => fetch(`${base}${String(input)}`, init)

// The seeded demo user.
const aryan: User = { id: 1, name: 'Aryan', language: 'en-IN', voice_id: null }

let container: HTMLDivElement
let root: Root

async function mount(node: ReactNode) {
  await act(async () => root.render(node))
  // a few real round trips
  for (let i = 0; i < 6; i++) await act(async () => new Promise((r) => setTimeout(r, 60)))
}

function expectClean() {
  const text = container.textContent ?? ''
  for (const bad of ['undefined', 'NaN', '[object Object]', 'Invalid Date'])
    expect(text, `screen shows "${bad}"`).not.toContain(bad)
  expect(container.querySelector('[role="alert"]'), 'no error notice').toBeNull()
}

describe.skipIf(!base)('screens against a seeded backend', () => {
  beforeEach(() => {
    window.matchMedia = vi.fn().mockReturnValue({ matches: false }) as unknown as typeof window.matchMedia
    HTMLMediaElement.prototype.pause = vi.fn()
    for (const set of [setFetcher, setFamilyFetcher, setCareFetcher, setWishesFetcher, setShareFetcher]) set(live)
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  it('Home', async () => {
    await mount(<Home user={aryan} onEnterCall={() => {}} onRedoVoice={() => {}} onSignOut={() => {}} onOpenNotes={() => {}} onOpenCare={() => {}} onRecordNote={() => {}} />)
    expectClean()
    expect(container.querySelectorAll('.cst-member').length).toBeGreaterThan(0)
  })
  it('Family', async () => {
    await mount(<FamilyPage user={aryan} onEnterCall={() => {}} onHome={() => {}} onRecordNote={() => {}} onOpenCare={() => {}} onOpenWishes={() => {}} onOpenMemoryBook={() => {}} />)
    expectClean()
    expect(container.querySelectorAll('.family-member').length).toBeGreaterThan(0)
  })
  it('History', async () => {
    await mount(<History onHome={() => undefined} user={aryan} />)
    expectClean()
    expect(container.querySelectorAll('.history-list li').length).toBeGreaterThan(0)
    expect(container.textContent).toContain('Nani')
  })

  it('Notes', async () => {
    await mount(<Notes user={aryan} onBack={() => {}} onRecord={() => {}} />)
    expectClean()
    expect(container.querySelectorAll('.note').length).toBeGreaterThan(0)
  })

  it('Letters', async () => {
    await mount(<Letters user={aryan} onBack={() => {}} />)
    expectClean()
    expect(container.querySelectorAll('.letter').length).toBeGreaterThan(0)
  })

  it('Care', async () => {
    await mount(<Care user={aryan} onBack={() => {}} />)
    expectClean()
    expect(container.querySelectorAll('.care-note').length).toBeGreaterThan(0)
  })

  it('Wishes, every tab', async () => {
    await mount(<Wishes user={aryan} onBack={() => {}} />)
    expectClean()
    for (const t of Array.from(container.querySelectorAll<HTMLButtonElement>('[role="tab"]'))) {
      await act(async () => t.click())
      for (let i = 0; i < 4; i++) await act(async () => new Promise((r) => setTimeout(r, 60)))
      expectClean()
    }
  })

  it('Memory book', async () => {
    await mount(<MemoryBook user={aryan} onBack={() => {}} />)
    expectClean()
    expect(container.querySelectorAll('.book-item').length).toBeGreaterThan(0)
  })

  it('Summary of a seeded call, with care notes', async () => {
    const calls = (await (await live('/api/users/1/calls')).json()) as { calls: { room_code: string; summary: string; follow_ups: string[]; mood: string }[] }
    const c = calls.calls[0]
    await mount(
      <Summary partnerName="Nani" code={c.room_code} userId={1} onHome={() => {}} onCallAgain={() => {}} />,
    )
    expectClean()
    expect(container.textContent).toContain(c.summary)
  })
})

describe.skipIf(!base)('a whole call against the backend', () => {
  const roots: Root[] = []
  const boxes: HTMLDivElement[] = []
  // jsdom's own WebSocket: Node's built-in one can't fire jsdom's events on close.
  const Native =
    (globalThis as { jsdom?: { window: { WebSocket: typeof WebSocket } } }).jsdom?.window.WebSocket ?? globalThis.WebSocket

  beforeEach(async () => {
    window.matchMedia = vi.fn().mockReturnValue({ matches: false }) as unknown as typeof window.matchMedia
    HTMLMediaElement.prototype.pause = vi.fn()
    HTMLMediaElement.prototype.play = vi.fn().mockResolvedValue(undefined)
    URL.createObjectURL = vi.fn().mockReturnValue('blob:x')
    URL.revokeObjectURL = vi.fn()
    for (const set of [setFetcher, setFamilyFetcher, setCareFetcher, setWishesFetcher, setShareFetcher]) set(live)
    // jsdom swaps in its own Event, but the socket (undici) dispatches on Node's EventTarget,
    // which wants Node's Event: borrow it from a Node MessageEvent for this test.
    type Port = EventTarget & { on(type: string, fn: () => void): void; close(): void; postMessage(v: unknown): void }
    const { MessageChannel } = await nodeModule<{ MessageChannel: new () => { port1: Port; port2: Port } }>('node:worker_threads')
    const nodeEvent = await new Promise<typeof Event>((resolve) => {
      const ch = new MessageChannel()
      ch.port1.on('message', () => undefined)
      ch.port1.addEventListener('message', (e) => {
        resolve(Object.getPrototypeOf(e.constructor) as typeof Event)
        ch.port1.close()
      })
      ch.port2.postMessage(1)
    })
    vi.stubGlobal('Event', nodeEvent)
    const target = new URL(base)
    // The room socket is built from this page's host; send it to the test server instead.
    vi.stubGlobal(
      'WebSocket',
      class extends Native {
        constructor(url: string | URL) {
          const u = new URL(String(url))
          u.host = target.host
          super(u)
        }
      },
    )
  })

  afterEach(() => {
    for (const r of roots.splice(0)) act(() => r.unmount())
    for (const b of boxes.splice(0)) b.remove()
    vi.unstubAllGlobals()
  })

  const wait = (ms: number) => act(async () => new Promise((r) => setTimeout(r, ms)))
  async function until(check: () => boolean, ms = 4000) {
    for (let t = 0; t < ms && !check(); t += 100) await wait(100)
  }
  async function post(path: string, body: unknown) {
    const res = await live(`/api${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    return res.json()
  }
  function room(user: User, code: string, onEnded: (i: EndedInfo) => void) {
    const box = document.createElement('div')
    document.body.appendChild(box)
    const r = createRoot(box)
    boxes.push(box)
    roots.push(r)
    act(() => r.render(<CallRoom user={user} code={code} starters={[]} onEnded={onEnded} onLeave={() => {}} />))
    return box
  }

  it('host waits, guest joins, a turn arrives, the guest ends it', async () => {
    const host = (await post('/users', { name: 'Meera', language: 'en-IN' })) as User
    const guest = (await post('/users', { name: 'Ammamma', language: 'te-IN' })) as User
    const { code } = (await post('/rooms', { host_user_id: host.id })) as { code: string }
    const hostEnded = vi.fn()
    const guestEnded = vi.fn()

    const a = room(host, code, hostEnded)
    await until(() => a.querySelector('.call-title strong')?.textContent === 'Waiting for family')
    expect(a.querySelector('.call-title strong')?.textContent).toBe('Waiting for family')

    const b = room(guest, code, guestEnded)
    await until(() => a.querySelector('.call-title strong')?.textContent === 'You & Ammamma')
    expect(a.querySelector('.call-title strong')?.textContent).toBe('You & Ammamma')
    expect(a.querySelector('.call-title')?.textContent).toContain('తెలుగు')
    expect(b.querySelector('.call-title strong')?.textContent).toBe('You & Meera')

    // A turn from the guest (the fake provider ignores the audio), as the server would push it.
    const { execFileSync } = await nodeModule<{ execFileSync: (cmd: string, args: string[]) => unknown }>('node:child_process')
    const { writeFileSync } = await nodeModule<{ writeFileSync: (path: string, data: Uint8Array) => void }>('node:fs')
    const wav = '/tmp/saath-live-contract.wav'
    // one second of 16 kHz mono silence as a WAV file
    const bytes = new Uint8Array(44 + 32000)
    const v = new DataView(bytes.buffer)
    const tag = (at: number, t: string) => [...t].forEach((c, i) => v.setUint8(at + i, c.charCodeAt(0)))
    tag(0, 'RIFF'); v.setUint32(4, 36 + 32000, true); tag(8, 'WAVEfmt '); v.setUint32(16, 16, true)
    v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, 16000, true); v.setUint32(28, 32000, true)
    v.setUint16(32, 2, true); v.setUint16(34, 16, true); tag(36, 'data'); v.setUint32(40, 32000, true)
    writeFileSync(wav, bytes)
    execFileSync('curl', ['-s', '-X', 'POST', `${base}/api/rooms/${code}/turns`, '-F', `user_id=${guest.id}`, '-F', `audio=@${wav}`])
    await until(() => a.querySelectorAll('.bubble:not(.pending)').length === 1)
    const bubble = a.querySelector('.bubble:not(.pending)')!
    expect(bubble.querySelector('.who')?.textContent).toBe('Ammamma')
    expect(bubble.querySelector('.translation')?.textContent).toBeTruthy()
    expect(a.textContent).not.toContain('undefined')

    // The guest ends the call (two taps); both sides move on with the memory.
    const end = Array.from(b.querySelectorAll('button')).find((x) => x.textContent?.includes('End call'))!
    await act(async () => end.click())
    await act(async () => end.click())
    await until(() => guestEnded.mock.calls.length > 0 && hostEnded.mock.calls.length > 0)
    let memory: { status?: string; summary?: string } = {}
    for (let i = 0; i < 40 && memory.status !== 'ready'; i++) {
      memory = await (await live(`/api/rooms/${code}/memory`)).json()
      if (memory.status !== 'ready') await new Promise((r) => setTimeout(r, 100))
    }
    expect(memory.summary).toBeTruthy()
    expect(hostEnded.mock.calls[0][0].partnerName).toBe('Ammamma')
  }, 20000)
})

