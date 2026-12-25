// @vitest-environment jsdom
import '../test/failOnConsole'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { lettersApi, normaliseLetter, setCareFetcher } from '../lib/careApi'
import { setFamilyFetcher } from '../lib/familyApi'
import { setWishesFetcher } from '../lib/wishesApi'
import { Letters } from '../screens/Letters'
import { MemoryBook } from '../screens/MemoryBook'
import { RecordNote } from '../screens/RecordNote'
import { dayFromToday, OpenOnPicker } from './OpenOnPicker'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

const me = { id: 1, name: 'Aryan', language: 'en-IN' as const, voice_id: null }
const nani = { id: 2, name: 'Nani', language: 'ta-IN' as const, voice_id: null }

let container: HTMLDivElement
let root: Root

const mount = (node: React.ReactNode) =>
  act(async () => {
    root.render(node)
    await new Promise((r) => setTimeout(r, 0))
  })
const button = (text: string) =>
  Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes(text)) as HTMLButtonElement
const click = (text: string) =>
  act(async () => {
    button(text).click()
    await new Promise((r) => setTimeout(r, 0))
  })
function type(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
}

beforeEach(() => {
  window.matchMedia = vi.fn().mockReturnValue({ matches: false }) as unknown as typeof window.matchMedia
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  setFamilyFetcher(async () => json(200, { family: [] }))
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  for (const set of [setCareFetcher, setFamilyFetcher, setWishesFetcher]) set((...args) => fetch(...args))
})

describe('letters that open on a chosen day', () => {
  it('shows a waiting letter as sealed, with nothing to open', async () => {
    const sealed = { id: 9, sender: nani, recipient: me, translation: '', text: '', sealed: true, opens_at: '2027-01-14T00:00:00+00:00' }
    setCareFetcher(async () => json(200, { inbox: [sealed], sent: [], unread: 0 }))
    await mount(<Letters user={me} onBack={() => undefined} />)
    expect(container.textContent).toContain('A sealed letter from Nani')
    expect(container.querySelector('.letter-head')).toBeNull()
  })

  it('offers family days for that person and any later day', async () => {
    const row = { occasion: 'birthday', label: 'Birthday', kind: 'personal', date: '2027-01-05', days_until: 12, user: nani, display_name: 'Nani' }
    const papa = { ...row, label: 'Papa day', user: { ...nani, id: 3, name: 'Papa' } }
    setWishesFetcher(async () => json(200, { upcoming: [row, papa] }))
    const picked = vi.fn()
    await mount(<OpenOnPicker user={me} to={nani} toName="Nani" value="" onChange={picked} />)
    expect(button('Papa day')).toBeUndefined()
    await click('Birthday')
    expect(picked).toHaveBeenCalledWith('2027-01-05')
    expect(container.querySelector<HTMLInputElement>('input[type="date"]')!.min).toBe(dayFromToday(1))
    expect(dayFromToday(1, new Date(2026, 11, 31))).toBe('2027-01-01')
  })

  it('sends the day only when one is chosen', async () => {
    const forms: FormData[] = []
    setCareFetcher(async (_url, init) => {
      forms.push(init!.body as FormData)
      return json(200, { id: 1, translation: 'x' })
    })
    await lettersApi.send(1, 2, [new Blob(['x'])])
    await lettersApi.send(1, 2, [new Blob(['x'])], '2027-01-05')
    expect(forms.map((f) => f.get('open_on'))).toEqual([null, '2027-01-05'])
    expect(forms[1].get('tz')).toBe(String(-new Date(2027, 0, 5).getTimezoneOffset()))
    expect(normaliseLetter({ id: 1, translation: 'x' })).toMatchObject({ sealed: false, opensAt: null })
  })
})

describe('typed notes', () => {
  it('sends what was typed, and keeps it when sending fails', async () => {
    const sent: FormData[] = []
    let ok = false
    setFamilyFetcher(async (_url, init) => {
      sent.push(init!.body as FormData)
      return ok
        ? json(200, { id: 5, sender_id: 1, recipient_id: 2, transcript: 'I got home', translation: 'நான் வந்துவிட்டேன்' })
        : json(502, { error: { code: 'upstream_error', message: 'x' } })
    })
    await mount(<RecordNote user={me} to={{ user: nani, displayName: 'Nani', replyToId: 4 }} onBack={() => undefined} onDone={() => undefined} />)
    await click('Type it instead')
    expect(button('Send to Nani').disabled).toBe(true)
    await act(async () => type(container.querySelector('textarea')!, ' I got home '))
    await click('Send to Nani')
    expect(container.querySelector('.notice')).not.toBeNull()
    expect(container.querySelector('textarea')!.value).toBe(' I got home ')
    ok = true
    await click('Send to Nani')
    expect(sent[1].get('text')).toBe('I got home')
    expect(sent[1].get('reply_to_id')).toBe('4')
    expect(container.textContent).toContain('Sent to Nani')
    expect(container.textContent).toContain('You wrote')
  })
})

describe('memory book search', () => {
  it('asks the server for the words and kind, and says when nothing matches', async () => {
    const urls: string[] = []
    const people = [{ user: nani, display_name: 'Nani', count: 1 }]
    const item = { id: 'letter:1', kind: 'letter', at: '2026-12-01T00:00:00+00:00', title: 'Letter from Nani', text: 'Mangoes' }
    setWishesFetcher(async (url) => {
      urls.push(String(url))
      const none = String(url).includes('q=')
      return json(200, { total: none ? 0 : 1, people, months: none ? [] : [{ month: '2026-12', label: 'December 2026', items: [item] }] })
    })
    await mount(<MemoryBook user={me} onBack={() => undefined} />)
    expect(container.querySelector('.book-recap')).not.toBeNull()
    await click('Letters')
    expect(urls[urls.length - 1]).toContain('kinds=letter')
    expect(container.textContent).toContain('1 moment found')
    expect(container.querySelector('.book-recap')).toBeNull()
    await act(async () => {
      type(container.querySelector('input[type="search"]')!, 'zebra')
      await new Promise((r) => setTimeout(r, 450))
    })
    expect(urls[urls.length - 1]).toContain('q=zebra')
    expect(container.textContent).toContain('No moments match')
    expect(container.textContent).not.toContain('Nothing here yet')
  })
})
