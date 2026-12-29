// @vitest-environment jsdom
import '../test/failOnConsole'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setFetcher, type User } from '../lib/api'
import { setFamilyFetcher } from '../lib/familyApi'
import { setCareFetcher } from '../lib/careApi'
import { setElderFetcher } from '../lib/elderApi'
import { FamilyPage } from './FamilyPage'
import { History } from './History'
import { Home } from './Home'
import { Notes } from './Notes'
import { RecordNote } from './RecordNote'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

const me: User = { id: 1, name: 'Asha', language: 'en-IN', voice_id: 'v1' }
const nani = { id: 2, name: 'Kamala', language: 'ta-IN', voice_id: null }
const papa = { id: 3, name: 'Raj', language: 'hi-IN', voice_id: null }

const familyBody = {
  family: [
    {
      user: papa,
      nickname: null,
      display_name: 'Raj',
      last_call_at: '2026-12-22T10:00:00+00:00',
      days_since_last_call: 1,
      call_count: 1,
      starters: [],
      unread_notes: 0,
    },
    {
      user: nani,
      nickname: 'Nani',
      display_name: 'Nani',
      last_call_at: '2026-12-10T10:00:00+00:00',
      days_since_last_call: 13,
      call_count: 4,
      starters: ['How is the knee?'],
      unread_notes: 2,
    },
  ],
}

const streakBody = {
  current_weeks: 3,
  best_weeks: 3,
  called_this_week: true,
  at_risk: false,
  total_calls: 5,
  history: [
    { week_start: '2026-12-07', called: true },
    { week_start: '2026-12-14', called: true },
    { week_start: '2026-12-21', called: true },
  ],
  nudges: [
    { user: nani, display_name: 'Nani', days_since_last_call: 13, starters: ['How is the knee?', 'Did the rain stop?'] },
  ],
}

const note = {
  id: 7,
  sender_id: 2,
  recipient_id: 1,
  sender: nani,
  recipient: me,
  reply_to_id: null,
  source_language: 'ta-IN',
  target_language: 'en-IN',
  transcript: 'சாப்பிட்டியா?',
  translation: 'Did you eat?',
  voice: 'cloned',
  audio_url: '/api/note-audio/7.wav',
  duration_s: 3,
  created_at: '2026-12-22T10:00:00+00:00',
  read_at: null,
  unread: true,
}

let container: HTMLDivElement
let root: Root

async function mount(node: React.ReactNode) {
  await act(async () => root.render(node))
  await act(async () => new Promise((r) => setTimeout(r, 0)))
}

const flush = () => act(async () => new Promise((r) => setTimeout(r, 0)))

const button = (text: string) =>
  Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes(text)) as
    | HTMLButtonElement
    | undefined

function typeInto(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  setter.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

beforeEach(() => {
  window.matchMedia = vi.fn().mockReturnValue({ matches: false }) as unknown as typeof window.matchMedia
  HTMLMediaElement.prototype.pause = vi.fn()
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  // Home's own calls (past calls, next call, rooms) go through api.ts.
  setFetcher(async (url) => {
    if (String(url) === '/api/rooms') return json(200, { code: 'NANI23' })
    return json(200, String(url).includes('/calls') ? { calls: [] } : { starters: [] })
  })
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  setFamilyFetcher((...args) => fetch(...args))
  setCareFetcher((...args) => fetch(...args))
  setElderFetcher((...args) => fetch(...args))
  vi.unstubAllGlobals()
})

const homeProps = {
  user: me,
  onEnterCall: () => undefined,
  onRedoVoice: () => undefined,
  onSignOut: () => undefined,
}

const familyProps = {
  user: me,
  onEnterCall: () => undefined,
  onHome: () => undefined,
  onRecordNote: () => undefined,
  onOpenCare: () => undefined,
  onOpenWishes: () => undefined,
  onOpenMemoryBook: () => undefined,
}

describe('Home and Family pages', () => {

  it('shows the call target skeleton only during the first family load', async () => {
    let resolveFamily!: (response: Response) => void
    setFamilyFetcher((url) => String(url).includes('/family')
      ? new Promise<Response>((resolve) => { resolveFamily = resolve })
      : Promise.resolve(json(200, { inbox: [], sent: [], unread: 0 })))
    await mount(<Home {...homeProps} />)
    expect(container.querySelector('.home-family-loading.skeleton-group')).not.toBeNull()
    await act(async () => resolveFamily(json(200, familyBody)))
    await flush()
    expect(container.querySelector('.skeleton-group')).toBeNull()
    expect(container.textContent).toContain('Call Nani')

    setFamilyFetcher(async (url) => {
      if (String(url).includes('/family')) throw new TypeError('offline')
      return json(200, { inbox: [], sent: [], unread: 0 })
    })
    await mount(<Home {...homeProps} user={{ ...me, id: 4 }} />)
    await flush()
    expect(container.querySelector('.skeleton-group')).toBeNull()
  })

  it('shows FamilyPage skeleton only until its family request settles', async () => {
    let resolveFamily!: (response: Response) => void
    setFamilyFetcher((url) => String(url).includes('/family')
      ? new Promise<Response>((resolve) => { resolveFamily = resolve })
      : Promise.resolve(json(200, { inbox: [], sent: [], unread: 0 })))
    await mount(<FamilyPage {...familyProps} />)
    expect(container.querySelector('.skeleton-group')).not.toBeNull()
    await act(async () => resolveFamily(json(200, familyBody)))
    await flush()
    expect(container.querySelector('.skeleton-group')).toBeNull()

    setFamilyFetcher(async (url) => {
      if (String(url).includes('/family')) throw new TypeError('offline')
      return json(200, { inbox: [], sent: [], unread: 0 })
    })
    await mount(<FamilyPage {...familyProps} user={{ ...me, id: 4 }} />)
    await flush()
    expect(container.querySelector('.skeleton-group')).toBeNull()
  })

  it('shows the family, streak, nudge and unread badge', async () => {
    setFamilyFetcher(async (url) => {
      const u = String(url)
      if (u.includes('/family')) return json(200, familyBody)
      if (u.includes('/streak')) return json(200, streakBody)
      return json(200, { inbox: [note], sent: [], unread: 2 })
    })
    const onOpenNotes = vi.fn()
    await mount(<Home {...homeProps} onOpenNotes={onOpenNotes} onRecordNote={() => undefined} onOpen={() => undefined} />)

    expect(container.textContent).toContain('Memory book')
    expect(container.textContent).toContain('3 weeks in a row')
    expect(container.querySelectorAll('.streak-week.called')).toHaveLength(3)
    expect(container.textContent).toContain('Ask Nani: How is the knee?')
    expect(container.textContent).toContain('Ask Nani: Did the rain stop?')

    const entry = container.querySelector('.notes-entry') as HTMLButtonElement
    expect(entry.querySelector('.unread-badge')?.textContent).toBe('2')
    expect(entry.getAttribute('aria-label')).toBe('Voice notes, 2 unread')
    await act(async () => entry.click())
    expect(onOpenNotes).toHaveBeenCalledOnce()

    await mount(<FamilyPage {...familyProps} />)
    const names = Array.from(container.querySelectorAll('.family-name')).map((n) => n.firstChild?.textContent)
    expect(names).toEqual(['Raj', 'Nani'])
    expect(container.querySelector('.family-lang[lang="ta"]')?.textContent).toBe('தமிழ்')
    expect(container.textContent).toContain('Last call 13 days ago')
    expect(container.textContent).toContain('Last call yesterday')
    // The longest silence is the one thing to do today, and a row opens to show the rest.
    expect(container.querySelector('.family-next')?.textContent).toContain('Call Nani today')
    expect(container.querySelectorAll('.btn-primary')).toHaveLength(1)
    await act(async () => (container.querySelector('#member-2 .family-toggle') as HTMLButtonElement).click())
    expect(container.querySelector('#member-2')?.textContent).toContain('4 calls on Saath')
  })

  it('calls again in one tap', async () => {
    setFamilyFetcher(async (url) => {
      const u = String(url)
      if (u.includes('/family')) return json(200, familyBody)
      if (u.includes('/streak')) return json(200, { ...streakBody, nudges: [] })
      return json(200, { inbox: [], sent: [], unread: 0 })
    })
    const onEnterCall = vi.fn()
    await mount(<FamilyPage {...familyProps} onEnterCall={onEnterCall} />)
    const callNani = Array.from(container.querySelectorAll('.family-member'))[1].querySelector(
      '.family-call',
    ) as HTMLButtonElement
    await act(async () => callNani.click())
    await flush()
    expect(onEnterCall).toHaveBeenCalledWith('NANI23')
  })

  it('rings the person from Home and from Family, then goes into the call', async () => {
    const rung: unknown[] = []
    setElderFetcher(async (url, init) => {
      if (String(url) !== '/api/rings') return json(200, { schedules: [] })
      rung.push(JSON.parse(String(init?.body)))
      return json(201, { id: 11, status: 'ringing', room_code: 'NANI23', caller: me, callee: nani, display_name: 'Nani', seconds_left: 60 })
    })
    setFamilyFetcher(async (url) => {
      const u = String(url)
      if (u.includes('/family')) return json(200, familyBody)
      if (u.includes('/streak')) return json(200, { ...streakBody, nudges: [] })
      return json(200, { inbox: [], sent: [], unread: 0 })
    })
    const onEnterCall = vi.fn()
    const onRinging = vi.fn()

    await mount(<Home {...homeProps} onEnterCall={onEnterCall} onRinging={onRinging} />)
    await flush()
    await act(async () => button('Call Nani')!.click())
    await flush()
    expect(rung).toEqual([{ to_user_id: 2, room_code: 'NANI23' }])
    expect(onRinging).toHaveBeenLastCalledWith(expect.objectContaining({ id: 11 }), 'Nani')
    expect(onEnterCall).toHaveBeenLastCalledWith('NANI23')

    await mount(<FamilyPage {...familyProps} onEnterCall={onEnterCall} onRinging={onRinging} />)
    await flush()
    await act(async () => (container.querySelector('#member-2 .family-call') as HTMLButtonElement).click())
    await flush()
    expect(rung).toHaveLength(2)
    expect(onRinging).toHaveBeenCalledTimes(2)
    expect(onEnterCall).toHaveBeenCalledTimes(2)
  })

  it('renames someone with a nickname', async () => {
    const puts: unknown[] = []
    setFamilyFetcher(async (url, init) => {
      const u = String(url)
      if (init?.method === 'PUT') {
        puts.push({ url: u, body: JSON.parse(String(init.body)) })
        return json(200, { user: papa, nickname: 'Papa', display_name: 'Papa' })
      }
      if (u.includes('/family')) return json(200, familyBody)
      if (u.includes('/streak')) return json(200, streakBody)
      return json(200, { inbox: [], sent: [], unread: 0 })
    })
    await mount(<FamilyPage {...familyProps} />)
    await act(async () => (container.querySelector('.family-toggle') as HTMLButtonElement).click())
    await act(async () => button('What are they to you?')!.click())
    await act(async () => button('Papa')!.click())
    await flush()
    expect(puts).toEqual([{ url: '/api/users/1/family/3', body: { nickname: 'Papa' } }])
    expect(container.querySelector('.family-name')?.firstChild?.textContent).toBe('Papa')
    expect(container.textContent).toContain('Raj') // real name still shown under the nickname
  })

  it('still works when the family endpoints fail, and says so with a retry', async () => {
    let online = false
    setFamilyFetcher(async (url) => {
      if (!online) throw new TypeError('offline')
      return String(url).includes('/family') ? json(200, familyBody) : json(200, { inbox: [], sent: [], unread: 0 })
    })
    await mount(<Home {...homeProps} onOpenNotes={() => undefined} />)
    expect(container.textContent).toContain('Start a call')
    expect(container.querySelector('.streak-badge')!.textContent).toContain('Your weekly streak')
    expect(container.querySelector('.notes-entry .unread-badge')).toBeNull()
    await mount(<FamilyPage {...familyProps} />)
    // A failed load is not an empty family.
    expect(container.textContent).not.toContain('Everyone you call shows up here')
    const alert = container.querySelector('.home-family [role="alert"]')
    expect(alert?.textContent).toContain("didn't load")
    online = true
    await act(async () => button('Try again')!.click())
    await flush()
    expect(container.querySelector('.home-family [role="alert"]')).toBeNull()
    expect(container.querySelectorAll('.family-member').length).toBe(2)
  })

  it('shows a retry when past calls fail to load', async () => {
    let fail = true
    setFetcher(async (url) => {
      if (String(url).includes('/calls') && fail) throw new TypeError('offline')
      return json(200, String(url).includes('/calls') ? { calls: [{ room_code: 'AB12CD', summary: 'Talked about rain', mood: 'warm', with: nani }] } : { starters: [] })
    })
    setFamilyFetcher(async () => json(200, { family: [] }))
    await mount(<History user={me} onHome={() => undefined} />)
    const past = container.querySelector('.past-card')!
    expect(past.textContent).toContain("Past calls didn't load")
    expect(past.textContent).not.toContain('No calls yet')
    fail = false
    await act(async () => (past.querySelector('.notice-retry') as HTMLButtonElement).click())
    await flush()
    expect(past.textContent).toContain('Talked about rain')
    expect(past.querySelector('[role="alert"]')).toBeNull()
  })

  it('keeps the rename form open on a failed save, and Escape closes it with focus back', async () => {
    setFamilyFetcher(async (url, init) => {
      if ((init as RequestInit | undefined)?.method === 'PUT') throw new TypeError('offline')
      return String(url).includes('/family') ? json(200, familyBody) : json(200, { inbox: [], sent: [], unread: 0 })
    })
    await mount(<FamilyPage {...familyProps} />)
    const card = container.querySelector('#member-3')!
    await act(async () => (card.querySelector('.family-toggle') as HTMLButtonElement).click())
    await act(async () => (card.querySelector('.family-rename') as HTMLButtonElement).click())
    const input = card.querySelector('input') as HTMLInputElement
    await act(async () => typeInto(input, 'Papa'))
    await act(async () => (card.querySelector('form') as HTMLFormElement).requestSubmit())
    await flush()
    // The error is shown and the form stays open (no unhandled rejection).
    expect(container.querySelector('.family-screen > [role="alert"]')).not.toBeNull()
    expect(card.querySelector('form')).not.toBeNull()
    await act(async () => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
    expect(card.querySelector('form')).toBeNull()
    expect(document.activeElement).toBe(card.querySelector('.family-rename'))
  })
})

describe('Home care notes', () => {
  const careBody = {
    user_id: 1,
    open_count: 3,
    notes: [],
    by_person: [
      { user: nani, count: 2, kinds: ['health', 'follow_up'] },
      { user: papa, count: 1, kinds: ['low_mood'] },
    ],
  }

  const familyOnly = () =>
    setFamilyFetcher(async (url) => {
      const u = String(url)
      if (u.includes('/family')) return json(200, familyBody)
      if (u.includes('/streak')) return json(200, { ...streakBody, nudges: [] })
      return json(200, { inbox: [], sent: [], unread: 0 })
    })

  const card = (name: string) =>
    Array.from(container.querySelectorAll('.family-member')).find(
      (m) => m.querySelector('.family-name')?.firstChild?.textContent === name,
    ) as HTMLElement

  it('shows an invite in the voice circle when the family is empty', async () => {
    setFamilyFetcher(async () => json(200, { family: [] }))
    const onAddFamily = vi.fn()
    await mount(<Home {...homeProps} onAddFamily={onAddFamily} />)
    expect(container.querySelector('.home-family-empty')?.textContent).toContain('People you call show up here')
    await act(async () => button('Invite family')!.click())
    expect(onAddFamily).toHaveBeenCalledOnce()
    expect(container.textContent).toContain('Used to speak for you in calls, letters, wishes and voice notes. You can delete it.')
  })

  it('puts a care dot with a count, label and kinds on each card', async () => {
    familyOnly()
    const urls: string[] = []
    setCareFetcher(async (url) => {
      urls.push(String(url))
      return json(200, careBody)
    })
    const onOpenCare = vi.fn()
    await mount(<FamilyPage {...familyProps} onOpenCare={onOpenCare} />)
    expect(urls).toEqual(['/api/users/1/care'])

    const dot = card('Nani').querySelector('.care-dot') as HTMLButtonElement
    expect(dot.tagName).toBe('BUTTON')
    expect(dot.getAttribute('aria-label')).toBe('2 care notes about Nani')
    expect(dot.querySelector('.care-dot-count')?.textContent).toBe('2')
    const tip = container.querySelector(`#${CSS.escape(dot.getAttribute('aria-describedby')!)}`)
    expect(tip?.textContent).toBe('Gentle reminder: Health, Follow-up')
    expect(card('Raj').querySelector('.care-dot')?.getAttribute('aria-label')).toBe('1 care note about Raj')
    // Names stay clean for the existing family tests.
    expect(card('Nani').querySelector('.family-name')?.firstChild?.textContent).toBe('Nani')

    await act(async () => dot.click())
    expect(onOpenCare).toHaveBeenCalledOnce()
  })

  it('shows a header chip with the total that opens Care', async () => {
    familyOnly()
    setCareFetcher(async () => json(200, careBody))
    const onOpenCare = vi.fn()
    await mount(<Home {...homeProps} onOpenCare={onOpenCare} />)
    const chip = container.querySelector('.home-head .care-chip') as HTMLButtonElement
    expect(chip.textContent).toBe('3 care notes')
    expect(chip.getAttribute('aria-label')).toBe('3 care notes, gentle reminders from your calls')
    await act(async () => chip.click())
    expect(onOpenCare).toHaveBeenCalledOnce()
  })

  it('marks members with care notes in the constellation', async () => {
    familyOnly()
    setCareFetcher(async () => json(200, { ...careBody, by_person: [careBody.by_person[0]], open_count: 2 }))
    await mount(<Home {...homeProps} />)
    const members = Array.from(container.querySelectorAll('.cst-member'))
    expect(members.map((m) => m.querySelector('.cst-care-ring') !== null)).toEqual([false, true])
  })

  it('is not a button without onOpenCare', async () => {
    familyOnly()
    setCareFetcher(async () => json(200, careBody))
    await mount(<Home {...homeProps} />)
    expect(container.querySelector('button.care-chip')).toBeNull()
    expect(container.querySelector('.care-chip')?.textContent).toBe('3 care notes')
  })

  it('hides quietly when care notes fail to load', async () => {
    familyOnly()
    setCareFetcher(async () => json(500, { error: { code: 'server', message: 'down' } }))
    await mount(<Home {...homeProps} onOpenCare={() => undefined} />)
    expect(container.querySelector('.care-chip')).toBeNull()
    expect(container.querySelector('.cst-care-ring')).toBeNull()
    expect(container.querySelector('[role="alert"]')).toBeNull()
    await mount(<FamilyPage {...familyProps} />)
    expect(container.querySelectorAll('.family-member')).toHaveLength(2)
    expect(container.querySelector('.care-dot')).toBeNull()
    expect(container.querySelector('[role="alert"]')).toBeNull()
  })

  it('hides when there are no open care notes', async () => {
    familyOnly()
    setCareFetcher(async () => json(200, { user_id: 1, open_count: 0, notes: [], by_person: [] }))
    await mount(<Home {...homeProps} onOpenCare={() => undefined} />)
    expect(container.querySelector('.care-chip')).toBeNull()
    await mount(<FamilyPage {...familyProps} />)
    expect(container.querySelector('.care-dot')).toBeNull()
  })
})

describe('Notes screen', () => {
  it('lists the inbox, plays a note in my language and marks it read', async () => {
    const played: string[] = []
    class FakeAudio {
      onended: (() => void) | null = null
      onerror: (() => void) | null = null
      constructor(readonly src: string) {}
      play() {
        played.push(this.src)
        return Promise.resolve()
      }
      pause() {}
    }
    vi.stubGlobal('Audio', FakeAudio)
    const reads: string[] = []
    setFamilyFetcher(async (url, init) => {
      const u = String(url)
      if (u.endsWith('/read')) {
        reads.push(`${u} ${String(init?.body)}`)
        return json(200, { ...note, unread: false, read_at: '2026-12-23T00:00:00+00:00' })
      }
      if (u.includes('/family')) return json(200, familyBody)
      return json(200, { inbox: [note], sent: [], unread: 1 })
    })
    const onRecord = vi.fn()
    await mount(<Notes user={me} onBack={() => undefined} onRecord={onRecord} />)

    expect(container.querySelector('.note-translation')?.textContent).toBe('Did you eat?')
    expect(container.querySelector('.note-original [lang="ta"]')?.textContent).toBe('சாப்பிட்டியா?')
    expect(container.querySelector('.notes-tab .unread-badge')?.textContent).toBe('1')
    expect(container.querySelector('.note.unread')).not.toBeNull()

    await act(async () => button('Play in English')!.click())
    await flush()
    expect(played).toEqual(['/api/note-audio/7.wav'])
    expect(reads).toEqual(['/api/notes/7/read {"user_id":1}'])
    expect(container.querySelector('.note.unread')).toBeNull()
    expect(container.querySelector('.notes-tab .unread-badge')).toBeNull()

    // Reply opens the recorder for the sender, using my nickname for them.
    await act(async () => button('Reply')!.click())
    expect(onRecord).toHaveBeenCalledWith({ user: nani, displayName: 'Nani', replyToId: 7 })

    // A new note can go to anyone in the family.
    await act(async () => (container.querySelector('.notes-family-row') as HTMLButtonElement).click())
    expect(onRecord).toHaveBeenLastCalledWith({ user: papa, displayName: 'Raj' })
  })

  it('shows the sent tab and an empty inbox', async () => {
    setFamilyFetcher(async (url) =>
      String(url).includes('/family')
        ? json(200, { family: [] })
        : json(200, { inbox: [], sent: [{ ...note, sender_id: 1, recipient_id: 2, sender: me, recipient: nani }], unread: 0 }),
    )
    await mount(<Notes user={me} onBack={() => undefined} onRecord={() => undefined} />)
    expect(container.textContent).toContain('No notes yet')
    await act(async () => button('Sent')!.click())
    expect(container.textContent).toContain('To Kamala')
    expect(container.textContent).toContain('You said')
  })
})

describe('RecordNote screen', () => {
  it('names who the note is for and their language', async () => {
    await mount(
      <RecordNote
        user={me}
        to={{ user: { ...nani, language: 'ta-IN' }, displayName: 'Nani' }}
        onBack={() => undefined}
        onDone={() => undefined}
      />,
    )
    expect(container.querySelector('h1')?.textContent).toBe('A note for Nani')
    expect(container.textContent).toContain('Nani hears it in தமிழ், in your voice.')
    expect(container.querySelector('[aria-label="Tap or hold to record a note for Nani"]')).not.toBeNull()
  })
})
