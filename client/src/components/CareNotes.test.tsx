// @vitest-environment jsdom
import '../test/failOnConsole'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setCareFetcher } from '../lib/careApi'
import { setFamilyFetcher } from '../lib/familyApi'
import { CareNotes } from './CareNotes'
import { Care } from '../screens/Care'
import { Summary } from '../screens/Summary'
import { setFetcher } from '../lib/api'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

const nani = { id: 2, name: 'Nani', language: 'ta-IN', voice_id: null }
const papa = { id: 3, name: 'Papa', language: 'hi-IN', voice_id: null }
const me = { id: 1, name: 'Aryan', language: 'en-IN' as const, voice_id: null }

const note = (over: Record<string, unknown> = {}) => ({
  id: 5,
  room_code: 'ABC234',
  kind: 'health',
  label: 'Health',
  headline: 'Nani mentioned a health problem or pain',
  suggestion: 'Ask how they are feeling on your next call.',
  probability: 0.82,
  about: nani,
  evidence: { turn_id: 3, speaker_id: 2, text: 'My knee hurts', language: 'en-IN' },
  done: false,
  ...over,
})

let container: HTMLDivElement
let root: Root

const flush = () => act(async () => new Promise((r) => setTimeout(r, 0)))
async function mount(node: React.ReactNode) {
  await act(async () => root.render(node))
  await flush()
}
const button = (text: string) =>
  Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes(text)) as HTMLButtonElement | undefined

beforeEach(() => {
  window.matchMedia = vi.fn().mockReturnValue({ matches: false }) as unknown as typeof window.matchMedia
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  vi.useRealTimers()
  act(() => root.unmount())
  container.remove()
  setCareFetcher((...args) => fetch(...args))
  setFamilyFetcher((...args) => fetch(...args))
})

describe('CareNotes on the summary', () => {
  it('waits while pending, then shows the note with its quote and no score', async () => {
    vi.useFakeTimers()
    let calls = 0
    setCareFetcher(async () => {
      calls += 1
      return calls === 1
        ? json(200, { status: 'pending', notes: [], checked: [] })
        : json(200, { status: 'ready', notes: [note()], checked: [], disclaimer: 'Not medical advice.' })
    })
    await act(async () => root.render(<CareNotes code="ABC234" userId={1} pollMs={60} />))
    await act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve() })
    expect(container.textContent).toContain('Looking back over the call')
    await act(async () => vi.advanceTimersByTimeAsync(60))
    expect(calls).toBe(2)
    expect(container.textContent).toContain('Nani mentioned a health problem or pain')
    expect(container.querySelector('.care-quote')?.textContent).toContain('My knee hurts')
    expect(container.textContent).not.toContain('82%')
    expect(container.textContent).not.toContain('Not medical advice.')
  })

  it('stops waiting after a while and offers to check again', async () => {
    let calls = 0
    let ready = false
    setCareFetcher(async () => {
      calls += 1
      return ready
        ? json(200, { status: 'ready', notes: [note()], checked: [] })
        : json(200, { status: 'pending', notes: [], checked: [] })
    })
    await mount(<CareNotes code="ABC234" userId={1} pollMs={1} />)
    await act(async () => new Promise((r) => setTimeout(r, 80)))
    expect(calls).toBe(12)
    expect(container.textContent).not.toContain('Looking back over the call')
    expect(container.textContent).toContain('taking longer than usual')
    ready = true
    await act(async () => button('Check again')!.click())
    await flush()
    expect(container.textContent).toContain('Nani mentioned')
  })

  it('offers to try again when the notes could not be loaded', async () => {
    let offline = true
    setCareFetcher(async () => {
      if (offline) throw new TypeError('Failed to fetch')
      return json(200, { status: 'ready', notes: [], checked: [] })
    })
    await mount(<CareNotes code="ABC234" userId={1} />)
    expect(container.querySelector('[role="alert"]')).not.toBeNull()
    offline = false
    await act(async () => button('Try again')!.click())
    await flush()
    expect(container.querySelector('[role="alert"]')).toBeNull()
    expect(container.textContent).toContain('Nothing to follow up')
  })

  it('renders nothing when the call had no check', async () => {
    setCareFetcher(async () => json(200, { status: 'skipped', notes: [], checked: [] }))
    await mount(<CareNotes code="ABC234" userId={1} />)
    expect(container.innerHTML).toBe('')
  })

  it('says when all is well', async () => {
    setCareFetcher(async () => json(200, { status: 'ready', notes: [], checked: [] }))
    await mount(<CareNotes code="ABC234" userId={1} />)
    expect(container.textContent).toContain('Nothing to follow up')
  })

  it('offers a retry when the check failed', async () => {
    const urls: string[] = []
    setCareFetcher(async (url) => {
      urls.push(String(url))
      return String(url).includes('/retry')
        ? json(200, { status: 'ready', notes: [note()], checked: [] })
        : json(200, { status: 'failed', notes: [], checked: [] })
    })
    await mount(<CareNotes code="ABC234" userId={1} />)
    await act(async () => button('Try again')!.click())
    await flush()
    expect(urls).toContain('/api/rooms/ABC234/care/retry')
    expect(container.textContent).toContain('Nani mentioned')
  })

  it('marks a note done', async () => {
    setCareFetcher(async (url) =>
      String(url).includes('/done') ? json(200, note({ done: true })) : json(200, { status: 'ready', notes: [note()], checked: [] }),
    )
    const onOpenCare = vi.fn()
    await mount(<CareNotes code="ABC234" userId={1} onOpenCare={onOpenCare} />)
    await act(async () => button('Mark done')!.click())
    await flush()
    expect(container.querySelector('.care-note.done')).not.toBeNull()
    expect(button('Done · undo')).toBeDefined()
    await act(async () => button('All care notes')!.click())
    expect(onOpenCare).toHaveBeenCalled()
  })

  it('shows on the call summary once the memory is written', async () => {
    let asked = 0
    setFetcher(async () =>
      ++asked < 3
        ? json(200, { status: 'pending' })
        : json(200, { status: 'ready', summary: 'You talked about the knee.', follow_ups: ['How is the knee?'], mood: 'warm' }),
    )
    setCareFetcher(async () => json(200, { status: 'ready', notes: [note()], checked: [] }))
    const onOpenLetters = vi.fn()
    await mount(
      <Summary
        partnerName="Nani"
        code="ABC234"
        userId={1}
        onHome={() => undefined}
        onCallAgain={() => undefined}
        onOpenLetters={onOpenLetters}
        onOpenCare={() => undefined}
        pollMs={5}
      />,
    )
    expect(container.querySelector('.care-card')).toBeNull()
    await act(async () => new Promise((r) => setTimeout(r, 80)))
    expect(container.textContent).toContain('You talked about the knee.')
    expect(container.querySelector('.care-card')).not.toBeNull()
    await act(async () => button('Write Nani a letter')!.click())
    expect(onOpenLetters).toHaveBeenCalled()
    expect(button('Plan the next call')).toBeUndefined() // nobody in the family matches this call
  })

  it('invites a guest to sign up instead of writing a letter', async () => {
    const onStart = vi.fn()
    await mount(
      <Summary partnerName="Dost (AI)" onHome={vi.fn()} onCallAgain={vi.fn()} onOpenLetters={vi.fn()} onStart={onStart} />,
    )
    expect(button('a letter')).toBeUndefined()
    await act(async () => button('Use your own name and voice')!.click())
    expect(onStart).toHaveBeenCalled()
  })
})

describe('Care screen', () => {
  it('groups open notes by person', async () => {
    setCareFetcher(async () =>
      json(200, {
        open_count: 2,
        notes: [
          note({ with: nani, call_at: '2026-12-20T10:00:00+00:00' }),
          note({ id: 6, kind: 'follow_up', label: 'Promise', headline: 'Papa promised something', with: papa, about: papa }),
        ],
        by_person: [],
      }),
    )
    await mount(<Care user={me} onBack={() => undefined} />)
    const heads = Array.from(container.querySelectorAll('.care-group .h2')).map((h) => h.textContent)
    expect(heads).toEqual(['Nani', 'Papa'])
    expect(container.textContent).toContain('2 open notes')
  })

  it('shows an empty state', async () => {
    setCareFetcher(async () => json(200, { open_count: 0, notes: [], by_person: [] }))
    await mount(<Care user={me} onBack={() => undefined} />)
    expect(container.textContent).toContain('All clear')
  })
})
