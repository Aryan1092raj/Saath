// @vitest-environment jsdom
import '../test/failOnConsole'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { setFetcher } from '../lib/api'
import { easyT } from '../lib/easyI18n'
import { EasyContact } from './EasyContact'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root
const onDone = vi.fn()
const onSaved = vi.fn()

beforeEach(() => {
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  setFetcher(null as never)
  vi.clearAllMocks()
})

const show = (link: string) =>
  act(async () => root.render(<EasyContact link={link} lang="ta-IN" onDone={onDone} onSaved={onSaved} />))
const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status })
const asha = { id: 1, name: 'Asha', language: 'en-IN' }

it('asks in their language and says the request was sent', async () => {
  setFetcher(async (_url, init) => reply(200, { user: asha, state: init?.method === 'POST' ? 'waiting' : 'new' }))
  await show('abcdefghij12')
  expect(container.textContent).toContain(easyT('ta-IN', 'addAsk', { name: 'Asha' }))
  await act(async () => container.querySelector('button')!.click())
  expect(container.textContent).toContain(easyT('ta-IN', 'asked', { name: 'Asha' }))
  expect(onSaved).not.toHaveBeenCalled()
})

it('says a link is dead, and drops a saved contact or your own link', async () => {
  setFetcher(async () => reply(404, { error: { code: 'not_found', message: 'This contact link no longer works.' } }))
  await show('abcdefghij12')
  expect(container.textContent).toContain(easyT('ta-IN', 'deadLink'))
  expect(onDone).not.toHaveBeenCalled()
  await show('42')
  expect(onDone).toHaveBeenCalledTimes(1)
  setFetcher(async () => reply(400, { error: { code: 'bad_input', message: 'This is your own link.' } }))
  await show('klmnopqrst34')
  expect(onDone).toHaveBeenCalledTimes(2)
})
