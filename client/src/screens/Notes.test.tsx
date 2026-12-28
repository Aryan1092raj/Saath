// @vitest-environment jsdom
import '../test/failOnConsole'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { setFamilyFetcher } from '../lib/familyApi'
import { Notes } from './Notes'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
const me = { id: 1, name: 'Aryan', language: 'en-IN' as const, voice_id: null }
let container: HTMLDivElement
let root: Root
const flush = () => act(async () => new Promise((r) => setTimeout(r, 0)))
const mount = async () => { await act(async () => root.render(<Notes user={me} onBack={() => undefined} onRecord={() => undefined} />)); await flush() }

beforeEach(() => { container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container) })
afterEach(() => { act(() => root.unmount()); container.remove(); setFamilyFetcher((...args) => fetch(...args)) })

describe('Notes loading', () => {
  it('shows the note rows while unknown and removes them after data or error', async () => {
    let release: (response: Response) => void = () => undefined
    setFamilyFetcher(async (url) => String(url).endsWith('/notes') ? new Promise<Response>((resolve) => { release = resolve }) : json(200, { family: [] }))
    await mount()
    expect(container.querySelector('.note-list.skeleton-group')?.getAttribute('role')).toBe('status')
    await act(async () => release(json(200, { inbox: [], sent: [], unread: 0 })))
    await flush()
    expect(container.querySelector('.note-list.skeleton-group')).toBeNull()

    act(() => root.unmount()); root = createRoot(container)
    setFamilyFetcher(async (url) => String(url).endsWith('/notes') ? json(500, { error: { code: 'internal', message: 'boom' } }) : json(200, { family: [] }))
    await mount()
    expect(container.querySelector('.note-list.skeleton-group')).toBeNull()
    expect(container.querySelector('.notice')).not.toBeNull()
  })
})
