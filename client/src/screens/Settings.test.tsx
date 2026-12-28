// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { describeDevice, normaliseDevices, setAccountFetcher, accountApi } from '../lib/accountApi'
import { loadSession, saveSession } from '../lib/session'
import { loadLivePref } from '../lib/storage'
import { Settings } from './Settings'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

const me = { id: 4, name: 'Aryan', language: 'en-IN' as const, voice_id: 'v-1' }

let container: HTMLDivElement
let root: Root
let calls: { url: string; method: string; body: unknown; auth?: string }[]
let reply: (url: string, method: string) => Response | Promise<Response>

beforeEach(() => {
  localStorage.clear()
  saveSession({ user: me, token: 'tok' })
  calls = []
  reply = (url) =>
    url.endsWith('/auth/sessions')
      ? json(200, {
          sessions: [
            { id: 1, created_at: null, last_seen_at: new Date().toISOString(), user_agent: 'Mozilla/5.0 (Linux; Android 14) Chrome/130.0 Mobile', current: true },
            { id: 2, created_at: null, last_seen_at: null, user_agent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14) Safari/605.1', current: false },
          ],
        })
      : json(200, {})
  setAccountFetcher(async (url, init) => {
    const headers = (init?.headers ?? {}) as Record<string, string>
    calls.push({
      url: String(url),
      method: init?.method ?? 'GET',
      body: init?.body ? JSON.parse(String(init.body)) : null,
      auth: headers.Authorization,
    })
    return await reply(String(url), init?.method ?? 'GET')
  })
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  setAccountFetcher((...args) => fetch(...args))
})

const flush = () => act(async () => new Promise((r) => setTimeout(r, 0)))

function typeInto(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  setter.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

const button = (text: string) =>
  Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.trim() === text) as
    | HTMLButtonElement
    | undefined

function mount(overrides: Partial<Parameters<typeof Settings>[0]> = {}) {
  const props = {
    user: me,
    theme: { colour: 'ember', mode: 'dark' } as const,
    onThemeChange: vi.fn(),
    onUserChange: vi.fn(),
    onRedoVoice: vi.fn(),
    onSignedOut: vi.fn(),
    onBack: vi.fn(),
    ...overrides,
  }
  act(() => root.render(<Settings {...props} />))
  return props
}

describe('Settings', () => {
  it('shows one title-line back button and calls its handler', async () => {
    const props = mount()
    await flush()
    const back = container.querySelector('button[aria-label="Back"]') as HTMLButtonElement
    expect(container.querySelectorAll('.back-button')).toHaveLength(1)
    expect(back.closest('.page-head-title-row')).not.toBeNull()
    await act(async () => back.click())
    expect(props.onBack).toHaveBeenCalledOnce()
  })

  it('shows signed-in device skeleton only while the first request is pending', async () => {
    let resolveSessions!: (response: Response) => void
    reply = (url) => url.endsWith('/auth/sessions')
      ? new Promise<Response>((resolve) => { resolveSessions = resolve })
      : json(200, {})
    mount()
    expect(container.querySelector('.settings-devices-loading.skeleton-group')).not.toBeNull()
    await act(async () => resolveSessions(json(200, { sessions: [] })))
    await flush()
    expect(container.querySelector('.settings-devices-loading')).toBeNull()

    reply = (url) => {
      if (url.endsWith('/auth/sessions')) throw new TypeError('offline')
      return json(200, {})
    }
    mount({ user: { ...me, id: 5 } })
    await flush()
    expect(container.querySelector('.settings-devices-loading')).toBeNull()
  })

  it('shows what to fill in for Cowork, and disconnects', async () => {
    const before = reply
    reply = (url, method) =>
      url.endsWith('/cowork-key')
        ? method === 'POST'
          ? json(201, { secret: 'saath_cw_abc' })
          : json(200, method === 'GET' ? { key: null } : { removed: 1 })
        : before(url, method)
    mount()
    await flush()
    const press = async (label: string) => {
      await act(async () => button(label)!.click())
      await flush()
    }
    const values = () => [...container.querySelectorAll<HTMLInputElement>('input[readonly]')].map((i) => i.value)
    expect(values()).toEqual([])
    await press('Connect Cowork')
    expect(values().slice(0, 3)).toEqual(['Saath', `${window.location.origin}/api/cowork/mcp`, 'saath_cw_abc'])
    await press('Disconnect')
    expect(values()).toEqual([])
  })

  it('lists signed-in devices and signs one out', async () => {
    mount()
    await flush()
    expect(container.textContent).toContain('Chrome on Android')
    expect(container.textContent).toContain('This device')
    expect(container.textContent).toContain('Safari on Mac')
    const signOutOther = Array.from(container.querySelectorAll('.settings-devices button'))[0] as HTMLButtonElement
    await act(async () => signOutOther.click())
    await flush()
    expect(calls.at(-1)).toMatchObject({ url: '/api/auth/sessions/2', method: 'DELETE', auth: 'Bearer tok' })
    expect(container.textContent).not.toContain('Safari on Mac')
  })

  it('saves a new name and language', async () => {
    reply = (_url, method) =>
      method === 'PATCH' ? json(200, { ...me, name: 'Aryan R', language: 'hi-IN' }) : json(200, { sessions: [] })
    const props = mount()
    await flush()
    const save = button('Save changes')!
    expect(save.disabled).toBe(true) // nothing changed yet
    await act(async () => typeInto(container.querySelector('input.input') as HTMLInputElement, '  Aryan   R '))
    const select = container.querySelector('select') as HTMLSelectElement
    await act(async () => {
      select.value = 'hi-IN'
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await act(async () => button('Save changes')!.click())
    await flush()
    expect(calls.find((c) => c.method === 'PATCH')).toMatchObject({
      url: '/api/users/4',
      body: { name: 'Aryan R', language: 'hi-IN' },
    })
    expect(props.onUserChange).toHaveBeenCalledWith({ ...me, name: 'Aryan R', language: 'hi-IN' })
    expect(container.textContent).toContain('Saved.')
  })

  it('deletes the cloned voice after a second tap', async () => {
    reply = (_url, method) =>
      method === 'DELETE' ? json(200, { user: { ...me, voice_id: null }, upstream: 'deleted' }) : json(200, { sessions: [] })
    const props = mount()
    await flush()
    await act(async () => button('Delete my cloned voice')!.click())
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false)
    await act(async () => button('Yes, delete my voice')!.click())
    await flush()
    expect(calls.find((c) => c.method === 'DELETE')?.url).toBe('/api/users/4/voice')
    expect(props.onUserChange).toHaveBeenCalledWith({ ...me, voice_id: null })
    expect(container.textContent).toContain('Your cloned voice is deleted')
  })

  it('saves the live mode default', async () => {
    mount()
    const live = Array.from(container.querySelectorAll('label.settings-switch')).find((l) =>
      l.textContent?.includes('live mode'),
    )!.querySelector('input') as HTMLInputElement
    await act(async () => live.click())
    expect(loadLivePref()).toBe(true)
  })

  it('turns anonymous usage counts off and links the legal pages', async () => {
    const onOpenPage = vi.fn()
    mount({ onOpenPage })
    const counts = Array.from(container.querySelectorAll('label.settings-switch')).find((l) =>
      l.textContent?.includes('Anonymous usage counts'),
    )!.querySelector('input') as HTMLInputElement
    expect(counts.checked).toBe(true)
    await act(async () => counts.click())
    expect(localStorage.getItem('saath.analytics')).toBe('off')
    await act(async () => button('Privacy policy')!.click())
    await act(async () => button('Terms of use')!.click())
    expect(onOpenPage.mock.calls).toEqual([['privacy'], ['terms']])
  })

  it('switches the theme', async () => {
    const props = mount()
    const radios = (group: string) =>
      Array.from(container.querySelectorAll<HTMLButtonElement>(`[aria-label="${group}"] [role="radio"]`))
    const shown = (group: string) => radios(group).map((b) => [b.textContent?.trim(), b.getAttribute('aria-checked')])
    expect(shown('Theme')).toEqual([['Ember', 'true'], ['Fern', 'false'], ['Bloom', 'false'], ['Dusk', 'false']])
    expect(shown('Dark or light')).toEqual([['Dark', 'true'], ['Light', 'false']])
    await act(async () => radios('Theme')[1].click())
    expect(props.onThemeChange).toHaveBeenLastCalledWith({ colour: 'fern', mode: 'dark' })
    await act(async () => radios('Dark or light')[1].click())
    expect(props.onThemeChange).toHaveBeenLastCalledWith({ colour: 'ember', mode: 'light' })
  })

  it('deletes the account only after DELETE is typed', async () => {
    reply = (_url, method) =>
      method === 'DELETE'
        ? json(200, { deleted: true, voice_upstream: 'deleted', removed: {} })
        : json(200, { sessions: [] })
    const props = mount()
    await flush()
    const del = button('Delete my account')!
    expect(del.disabled).toBe(true)
    const confirm = Array.from(container.querySelectorAll('input')).find((i) => i.id.endsWith('-confirm')) as HTMLInputElement
    await act(async () => typeInto(confirm, 'delet'))
    expect(button('Delete my account')!.disabled).toBe(true)
    await act(async () => typeInto(confirm, 'delete'))
    expect(button('Delete my account')!.disabled).toBe(false)
    await act(async () => button('Delete my account')!.click())
    await flush()
    expect(calls.find((c) => c.method === 'DELETE')).toMatchObject({ url: '/api/users/4', body: { confirm: 'delete' } })
    expect(loadSession()).toBeNull()
    expect(props.onSignedOut).toHaveBeenCalledWith(expect.stringContaining('deleted'))
  })

  it('signs out everywhere', async () => {
    reply = (url) => (url.endsWith('/logout-all') ? json(200, { revoked: 3 }) : json(200, { sessions: [] }))
    const props = mount()
    await flush()
    await act(async () => button('Sign out everywhere')!.click())
    await flush()
    expect(calls.at(-1)).toMatchObject({ url: '/api/auth/logout-all', method: 'POST' })
    expect(loadSession()).toBeNull()
    expect(props.onSignedOut).toHaveBeenCalledWith('You are signed out on every device.')
  })

  it('shows a friendly error when the server refuses', async () => {
    reply = (_url, method) =>
      method === 'PATCH'
        ? json(403, { error: { code: 'forbidden', message: 'You can only see or change your own things' } })
        : json(200, { sessions: [] })
    mount()
    await flush()
    await act(async () => typeInto(container.querySelector('input.input') as HTMLInputElement, 'New name'))
    await act(async () => button('Save changes')!.click())
    await flush()
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("someone else's account")
  })
})

describe('accountApi', () => {
  it('names devices from user agents', () => {
    expect(describeDevice('Mozilla/5.0 (Windows NT 10.0) Chrome/130.0 Safari/537.36 Edg/130.0')).toBe('Edge on Windows')
    expect(describeDevice('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0) Safari/604.1')).toBe('Safari on iPhone')
    expect(describeDevice('Mozilla/5.0 (X11; Linux x86_64; rv:120.0) Firefox/120.0')).toBe('Firefox on Linux')
    expect(describeDevice('')).toBe('Unknown device')
    expect(describeDevice('seed_demo.py')).toBe('seed_demo.py')
  })

  it('drops malformed session rows', () => {
    expect(normaliseDevices({ sessions: [{ id: 'x' }, null, { id: 3, user_agent: 'curl', current: true }] })).toEqual([
      { id: 3, createdAt: null, lastSeenAt: null, device: 'curl', current: true },
    ])
    expect(normaliseDevices(null)).toEqual([])
  })

  it('signs out locally even when the server is unreachable', async () => {
    setAccountFetcher(async () => {
      throw new TypeError('offline')
    })
    await expect(accountApi.signOut()).rejects.toMatchObject({ code: 'network' })
    expect(loadSession()).toBeNull()
  })

  it('builds a downloadable export', async () => {
    reply = () => json(200, { format: 'saath-export-1', account: { name: 'Aryan' } })
    const blob = await accountApi.exportData(4)
    expect(blob.type).toBe('application/json')
    expect(JSON.parse(await blob.text())).toMatchObject({ format: 'saath-export-1' })
    expect(calls.at(-1)).toMatchObject({ url: '/api/users/4/export', auth: 'Bearer tok' })
  })
})
