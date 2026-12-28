// @vitest-environment jsdom
import '../test/failOnConsole'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { setFetcher } from '../lib/api'
import { History } from './History'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
const me = { id: 1, name: 'Aryan', language: 'en-IN' as const, voice_id: null }
let container: HTMLDivElement
let root: Root
const flush = () => act(async () => new Promise((r) => setTimeout(r, 0)))
const mount = async () => { await act(async () => root.render(<History user={me} onHome={() => undefined} />)); await flush() }

beforeEach(() => { container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container) })
afterEach(() => { act(() => root.unmount()); container.remove(); setFetcher((...args) => fetch(...args)) })

describe('History loading', () => {
  it('shows call cards while unknown and removes them after data or error', async () => {
    let release: (response: Response) => void = () => undefined
    setFetcher(async () => new Promise<Response>((resolve) => { release = resolve }))
    await mount()
    expect(container.querySelector('.history-list.skeleton-group')?.getAttribute('role')).toBe('status')
    await act(async () => release(json(200, { calls: [] })))
    await flush()
    expect(container.querySelector('.history-list.skeleton-group')).toBeNull()
    expect(container.textContent).toContain('No calls yet.')

    act(() => root.unmount()); root = createRoot(container)
    setFetcher(async () => json(500, { error: { code: 'internal', message: 'boom' } }))
    await mount()
    expect(container.querySelector('.history-list.skeleton-group')).toBeNull()
    expect(container.querySelector('.notice')).not.toBeNull()
  })
})
