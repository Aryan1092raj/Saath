// @vitest-environment jsdom
import './test/failOnConsole'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from './App'
import { loadRest } from './screens/later'
import { saveSession } from './lib/session'
import { applyEasy } from './lib/elderApi'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

let easyOnServer = true
let container: HTMLDivElement
let root: Root

beforeAll(async () => void (await loadRest()))

beforeEach(() => {
  localStorage.clear()
  easyOnServer = true
  window.history.replaceState(null, '', '/')
  window.scrollTo = vi.fn() as unknown as typeof window.scrollTo
  window.matchMedia = vi.fn().mockReturnValue({ matches: false }) as unknown as typeof window.matchMedia
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit = {}) => {
      if (url === '/api/auth/me') return json(200, { id: 1, name: 'Kamala', language: 'ta-IN', voice_id: null, easy_mode: easyOnServer })
      if (url === '/api/users/1' && init.method === 'PATCH') {
        easyOnServer = JSON.parse(String(init.body)).easy_mode
        return json(200, { id: 1, name: 'Kamala', language: 'ta-IN', voice_id: null, easy_mode: easyOnServer })
      }
      if (url.includes('/family')) return json(200, { family: [] })
      if (url.endsWith('/rings')) return json(200, { rings: [] })
      if (url.endsWith('/schedules')) return json(200, { schedules: [], shared: [], next: null })
      if (url.endsWith('/notes')) return json(200, { inbox: [], sent: [], unread: 0 })
      return json(200, {})
    }),
  )
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  applyEasy(false)
  vi.unstubAllGlobals()
})

async function render() {
  await act(async () => {
    root.render(<App />)
  })
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0))
  })
}

describe('easy mode in the app', () => {
  it('takes easy mode from the server: big EasyHome, data-easy on <html>, no backdrop', async () => {
    saveSession({ token: 'tok', user: { id: 1, name: 'Kamala', language: 'ta-IN', voice_id: null } })
    await render()
    expect(document.documentElement.getAttribute('data-easy')).toBe('1')
    expect(container.querySelector('.easy-home')).not.toBeNull()
    expect(container.querySelector('.home')).toBeNull()
    expect(container.querySelector('.backdrop')).toBeNull()
    expect(localStorage.getItem('saath.easy.1')).toBe('1')
  })

  it('normal mode keeps the usual Home', async () => {
    easyOnServer = false
    saveSession({ token: 'tok', user: { id: 1, name: 'Kamala', language: 'ta-IN', voice_id: null } })
    await render()
    expect(document.documentElement.hasAttribute('data-easy')).toBe(false)
    expect(container.querySelector('.easy-home')).toBeNull()
    expect(container.querySelector('.home')).not.toBeNull()
  })

  it('turning it off in Settings brings the normal Home back', async () => {
    saveSession({ token: 'tok', user: { id: 1, name: 'Kamala', language: 'ta-IN', voice_id: null } })
    await render()
    await act(async () => {
      container.querySelector<HTMLButtonElement>('.easy-settings')!.click()
    })
    const box = Array.from(container.querySelectorAll('label'))
      .find((l) => l.textContent?.includes('Easy mode'))!
      .querySelector<HTMLInputElement>('input')!
    expect(box.checked).toBe(true)
    await act(async () => box.click())
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0))
    })
    expect(document.documentElement.hasAttribute('data-easy')).toBe(false)
    await act(async () => {
      container.querySelector<HTMLButtonElement>('.brand')!.click()
    })
    expect(container.querySelector('.home')).not.toBeNull()
  })
})
