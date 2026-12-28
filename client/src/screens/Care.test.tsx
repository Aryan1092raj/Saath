// @vitest-environment jsdom
import '../test/failOnConsole'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { setCareFetcher } from '../lib/careApi'
import { Care } from './Care'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
const me = { id: 1, name: 'Aryan', language: 'en-IN' as const, voice_id: null }
let container: HTMLDivElement
let root: Root
const flush = () => act(async () => new Promise((r) => setTimeout(r, 0)))
const mount = async () => { await act(async () => root.render(<Care user={me} onBack={() => undefined} />)); await flush() }

beforeEach(() => { container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container) })
afterEach(() => { act(() => root.unmount()); container.remove(); setCareFetcher((...args) => fetch(...args)) })

describe('Care loading', () => {
  it('shows grouped note cards while unknown and removes them after data or error', async () => {
    let release: (response: Response) => void = () => undefined
    setCareFetcher(async () => new Promise<Response>((resolve) => { release = resolve }))
    await mount()
    expect(container.querySelector('.care-loading.skeleton-group')?.getAttribute('role')).toBe('status')
    await act(async () => release(json(200, { notes: [] })))
    await flush()
    expect(container.querySelector('.care-loading.skeleton-group')).toBeNull()
    expect(container.textContent).toContain('All clear.')

    act(() => root.unmount()); root = createRoot(container)
    setCareFetcher(async () => json(500, { error: { code: 'internal', message: 'boom' } }))
    await mount()
    expect(container.querySelector('.care-loading.skeleton-group')).toBeNull()
    expect(container.querySelector('.notice')).not.toBeNull()
  })
})
