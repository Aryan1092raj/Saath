// @vitest-environment jsdom
import '../test/failOnConsole'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { api, type User } from '../lib/api'
import { dostLiveApi } from '../lib/dostLiveApi'
import { familyApi } from '../lib/familyApi'
import { DostLive } from './DostLive'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

interface Options {
  config: { agent_variables: Record<string, string> }
  stateCallback: (s: string) => void
  transcriptCallback: (m: { role: string; content: string }) => Promise<void>
}
const sdk = vi.hoisted(() => ({ options: null as unknown, stop: vi.fn(async () => {}), drop: () => {}, start: async () => {} }))

vi.mock('@sarvam/voice-agents-sdk/browser', () => ({
  InteractionType: { CALL: 'call' },
  AgentState: { CONNECTED: 'connected' },
  BrowserAudioInterface: class {},
  ConversationAgent: class {
    constructor(options: unknown) {
      sdk.options = options
    }
    start = () => sdk.start()
    waitForDisconnect = () => new Promise<void>((done) => (sdk.drop = done))
    stop = sdk.stop
  },
}))

const ME = { id: 1, name: 'Asha Rao', language: 'en-IN', voice_id: null } as User
const mic = vi.fn()
const onClose = vi.fn()
let container: HTMLDivElement
let root: Root
const status = () => container.querySelector('[role=status]')?.textContent
const alertText = () => container.querySelector('[role=alert]')?.textContent

beforeEach(() => {
  Element.prototype.scrollTo ??= () => {}
  sdk.options = null
  sdk.start = async () => {}
  sdk.stop.mockClear()
  mic.mockReset().mockResolvedValue({ getTracks: () => [{ stop: () => {} }] })
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: mic } })
  vi.spyOn(familyApi, 'family').mockResolvedValue([])
  vi.spyOn(dostLiveApi, 'card').mockResolvedValue('{"notes":[]}')
  vi.spyOn(dostLiveApi, 'keepNotes').mockResolvedValue({ kept: [] })
  vi.spyOn(api, 'nextCall').mockResolvedValue(['How was the exam?'])
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

async function call(user = ME) {
  await act(async () => root.render(<DostLive user={user} onClose={onClose} />))
  await act(async () => vi.waitFor(() => expect(sdk.options).not.toBeNull()))
  return sdk.options as Options
}

it('writes down both sides, shows helplines in danger, and hangs up when closed', async () => {
  vi.spyOn(dostLiveApi, 'check').mockImplementation(async (role) =>
    role === 'user' ? { translation: null, crisis: 'Please call 112 or 14416.' } : { translation: 'Hello', crisis: null },
  )
  const options = await call()
  expect(status()).toBe('Calling…')
  await act(async () => {
    options.stateCallback('connected')
    await options.transcriptCallback({ role: 'bot', content: 'नमस्ते' })
    await options.transcriptCallback({ role: 'user', content: 'I want.' })
    await options.transcriptCallback({ role: 'user', content: 'I want to die' })
  })
  expect(container.querySelectorAll('p.user')).toHaveLength(1)
  expect(status()).toContain('listening')
  expect(container.querySelector('p.dost')?.textContent).toBe('Dostनमस्तेHello')
  expect(container.querySelector('p.user')?.textContent).toBe('YouI want to die')
  expect(alertText()).toContain('14416')

  act(() => container.querySelector('button')!.click())
  expect(onClose).toHaveBeenCalled()
  act(() => root.unmount())
  expect(sdk.stop).toHaveBeenCalled()
  expect(dostLiveApi.keepNotes).toHaveBeenCalledTimes(1)
  expect(vi.mocked(dostLiveApi.keepNotes).mock.calls[0][0].map((l) => l.text)).toEqual(['नमस्ते', 'I want to die'])
  root = createRoot(container)
})

it('tells Dost who is calling, and nothing about a guest', async () => {
  expect((await call()).config.agent_variables).toEqual({
    person_name: 'Asha',
    family_names: 'not known',
    last_topic: 'How was the exam?',
    shared_card: '{"notes":[]}',
  })
  act(() => root.unmount())
  root = createRoot(container)
  sdk.options = null
  vi.mocked(api.nextCall).mockRejectedValue(new Error('offline'))
  expect(Object.values((await call({ ...ME, name: 'Guest' })).config.agent_variables)).toEqual(Array(4).fill('not known'))
})

it('keeps a line that arrives just as the call closes', async () => {
  const options = await call()
  vi.mocked(dostLiveApi.keepNotes).mockClear()
  act(() => {
    options.transcriptCallback({ role: 'user', content: 'My exam is on Monday' })
    root.unmount()
  })
  expect(vi.mocked(dostLiveApi.keepNotes).mock.calls[0][0].map((l) => l.text)).toEqual(['My exam is on Monday'])
  root = createRoot(container)
})

it('checks a line again when the first safety check fails', async () => {
  const check = vi
    .spyOn(dostLiveApi, 'check')
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValue({ translation: null, crisis: 'Please call 112 or 14416.' })
  const options = await call()
  vi.useFakeTimers()
  await act(async () => options.transcriptCallback({ role: 'user', content: 'I want to die' }))
  await act(async () => vi.advanceTimersByTimeAsync(1500))
  expect(check).toHaveBeenCalledTimes(2)
  expect(alertText()).toContain('14416')
})

it('never says it is listening when the microphone is blocked', async () => {
  mic.mockRejectedValue(Object.assign(new Error('no'), { name: 'NotAllowedError' }))
  await act(async () => root.render(<DostLive user={ME} onClose={onClose} />))
  await act(async () => vi.waitFor(() => expect(alertText()).toContain('needs your microphone')))
  expect(status()).toBe('Call ended')
  expect(sdk.options).toBeNull()
})

it('gives up after 15 seconds without a connection', async () => {
  await call()
  act(() => root.unmount())
  root = createRoot(container)
  sdk.options = null
  vi.useFakeTimers()
  await act(async () => root.render(<DostLive user={ME} onClose={onClose} />))
  await act(async () => vi.advanceTimersByTimeAsync(14_000))
  expect(status()).toBe('Calling…')
  await act(async () => vi.advanceTimersByTimeAsync(5_000))
  expect(alertText()).toContain('did not pick up')
  expect(sdk.stop).toHaveBeenCalled()
})

it('says the call ended when the network drops', async () => {
  const options = await call()
  await act(async () => options.stateCallback('connected'))
  expect(status()).toContain('listening')
  await act(async () => sdk.drop())
  expect(status()).toContain('Call ended')
  expect(sdk.stop).toHaveBeenCalled()
})

it('says so in plain words when the daily calls are used up', async () => {
  sdk.start = async () => {
    throw Object.assign(new Error('Rate limit exceeded. {"error":{}}'), { name: 'RateLimitError' })
  }
  await call()
  expect(alertText()).toContain('a lot of calls')
})
