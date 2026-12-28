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
  eventCallback: (e: { type: string }) => void
  transcriptCallback: (m: { role: string; content: string }) => Promise<void>
  endCallback: () => Promise<void>
}
const sdk = vi.hoisted(() => ({ options: null as unknown, stop: vi.fn(async () => {}), drop: () => {}, start: async () => {}, audio: null as null | { output: (chunk: Uint8Array, rate?: number) => Promise<void>; interrupt: () => void }, played: vi.fn(async () => {}), interrupted: vi.fn() }))

vi.mock('@sarvam/voice-agents-sdk/browser', () => ({
  InteractionType: { CALL: 'call' },
  AgentState: { CONNECTED: 'connected', SPEAKING: 'speaking', LISTENING: 'listening' },
  BrowserAudioInterface: class {
    output = sdk.played
    interrupt = sdk.interrupted
    constructor() {
      sdk.audio = this
    }
  },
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
const trackStop = vi.fn()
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
  trackStop.mockReset()
  mic.mockReset().mockResolvedValue({ getTracks: () => [{ stop: trackStop }] })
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
  await act(async () => root.render(<DostLive user={user} onClose={onClose} onAgain={vi.fn()} />))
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
  expect(container.querySelectorAll('p.user')).toHaveLength(2)
  expect(status()).toContain('listening')
  expect(container.querySelector('p.dost')?.textContent).toBe('Dostनमस्तेHello')
  expect(Array.from(container.querySelectorAll('p.user')).map((p) => p.textContent)).toEqual(['YouI want.', 'YouI want to die'])
  expect(alertText()).toContain('14416')

  act(() => container.querySelector('button')!.click())
  expect(onClose).toHaveBeenCalled()
  act(() => root.unmount())
  expect(sdk.stop).toHaveBeenCalled()
  expect(dostLiveApi.keepNotes).toHaveBeenCalledTimes(1)
  expect(vi.mocked(dostLiveApi.keepNotes).mock.calls[0][0].map((l) => l.text)).toEqual(['नमस्ते', 'I want.', 'I want to die'])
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
  sdk.audio = null
  sdk.played.mockClear()
  sdk.interrupted.mockClear()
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

it('keeps transcript callbacks as separate saved lines and attaches late checks to their own text', async () => {
  let resolveFirst!: (value: { translation: string | null; crisis: string | null }) => void
  const check = vi.spyOn(dostLiveApi, 'check').mockImplementationOnce(() => new Promise((resolve) => { resolveFirst = resolve }))
    .mockResolvedValue({ translation: 'Second translation', crisis: 'Please call 112.' })
  const options = await call()
  await act(async () => {
    await options.transcriptCallback({ role: 'user', content: 'I am' })
    await options.transcriptCallback({ role: 'user', content: 'I am okay' })
  })
  expect(check.mock.calls.map(([, text]) => text)).toEqual(['I am', 'I am okay'])
  await act(async () => resolveFirst({ translation: 'First translation', crisis: null }))
  const userLines = Array.from(container.querySelectorAll('p.user'))
  expect(userLines).toHaveLength(2)
  expect(userLines[0].textContent).toContain('I amFirst translation')
  expect(userLines[1].textContent).toContain('I am okaySecond translation')
  expect(alertText()).toContain('Please call 112.')
  act(() => root.unmount())
  expect(vi.mocked(dostLiveApi.keepNotes).mock.calls.at(-1)?.[0].map((line) => line.text)).toEqual(['I am', 'I am okay'])
  root = createRoot(container)
})

it('bounds caller details to 800 ms and keeps values that arrived in time', async () => {
  vi.useFakeTimers()
  vi.mocked(familyApi.family).mockImplementation(() => new Promise(() => {}))
  vi.mocked(api.nextCall).mockResolvedValue(['A timely topic'])
  await act(async () => root.render(<DostLive user={ME} onClose={onClose} onAgain={vi.fn()} />))
  await act(async () => { await Promise.resolve() })
  await act(async () => vi.advanceTimersByTimeAsync(800))
  await act(async () => vi.waitFor(() => expect(sdk.options).not.toBeNull()))
  expect((sdk.options as Options).config.agent_variables.last_topic).toBe('A timely topic')
  expect((sdk.options as Options).config.agent_variables.family_names).toBe('not known')
})

it('never says it is listening when the microphone is blocked', async () => {
  mic.mockRejectedValue(Object.assign(new Error('no'), { name: 'NotAllowedError' }))
  await act(async () => root.render(<DostLive user={ME} onClose={onClose} onAgain={vi.fn()} />))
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
  await act(async () => root.render(<DostLive user={ME} onClose={onClose} onAgain={vi.fn()} />))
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

it('can stop Dost and lets the next reply start without leaking queued audio', async () => {
  const options = await call()
  await act(async () => options.stateCallback('connected'))
  await act(async () => options.stateCallback('speaking'))
  expect(container.textContent).toContain('Dost is talking...')
  expect(container.textContent).toContain('Stop talking')

  const audio = sdk.audio!
  await act(async () => audio.output(new Uint8Array([0, 0])))
  act(() => Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes('Stop talking'))!.click())
  expect(sdk.interrupted).toHaveBeenCalledOnce()
  await act(async () => audio.output(new Uint8Array([0, 0])))
  expect(sdk.played).toHaveBeenCalledTimes(1)

  await act(async () => {
    await options.transcriptCallback({ role: 'user', content: 'Tell me more' })
    await audio.output(new Uint8Array([0, 0]))
  })
  expect(sdk.played).toHaveBeenCalledTimes(2)
})

it('returns the status to the caller after stopping and ignores the stopped reply callbacks', async () => {
  const options = await call()
  await act(async () => options.stateCallback('connected'))
  await act(async () => options.stateCallback('speaking'))
  act(() => Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes('Stop talking'))!.click())
  expect(status()).toBe('Your turn. Just talk.')
  expect(Array.from(container.querySelectorAll('button')).some((b) => b.textContent?.includes('Stop talking'))).toBe(false)
  await act(async () => options.stateCallback('speaking'))
  expect(status()).toBe('Your turn. Just talk.')
  await act(async () => {
    await options.transcriptCallback({ role: 'user', content: 'I have another question' })
    options.stateCallback('listening')
    options.stateCallback('speaking')
  })
  expect(status()).toBe('Dost is talking...')
  expect(Array.from(container.querySelectorAll('button')).some((b) => b.textContent?.includes('Stop talking'))).toBe(true)
})

it('starts Dost’s next reply after Stop talking even without another user transcript', async () => {
  const options = await call()
  await act(async () => { options.stateCallback('connected'); options.stateCallback('speaking') })
  act(() => Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes('Stop talking'))!.click())
  await act(async () => { await options.transcriptCallback({ role: 'bot', content: 'The stopped reply' }) })
  await act(async () => options.stateCallback('speaking'))
  expect(status()).toBe('Your turn. Just talk.')
  await act(async () => {
    options.stateCallback('listening')
    options.stateCallback('speaking')
  })
  expect(container.textContent).toContain('Waiting for Dost’s words')
  expect(status()).toBe('Dost is talking...')
  await act(async () => sdk.audio!.output(new Uint8Array([0, 0])))
  expect(sdk.played).toHaveBeenCalledOnce()
})

it('uses the SDK microphone constraints for the permission check', async () => {
  await call()
  expect(mic).toHaveBeenCalledOnce()
  expect(mic).toHaveBeenCalledWith({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } })
  expect(trackStop).toHaveBeenCalledOnce()
})

it('releases a microphone that finishes opening after the call unmounts', async () => {
  let resolveMic!: (stream: { getTracks: () => { stop: typeof trackStop }[] }) => void
  mic.mockImplementation(() => new Promise((resolve) => { resolveMic = resolve }))
  await act(async () => root.render(<DostLive user={ME} onClose={onClose} onAgain={vi.fn()} />))
  act(() => root.unmount())
  root = createRoot(container)
  await act(async () => resolveMic({ getTracks: () => [{ stop: trackStop }] }))
  expect(trackStop).toHaveBeenCalledOnce()
  expect(sdk.options).toBeNull()
})

it('stops the SDK when connection startup fails', async () => {
  sdk.start = async () => { throw new Error('connection failed') }
  await call()
  await act(async () => vi.waitFor(() => expect(sdk.stop).toHaveBeenCalled()))
  expect(trackStop).toHaveBeenCalledOnce()
  expect(status()).toBe('Call ended')
})

it('scrolls the feed when the pending Dost bubble appears', async () => {
  const options = await call()
  const scrollTo = vi.spyOn(Element.prototype, 'scrollTo').mockImplementation(() => {})
  await act(async () => { options.stateCallback('connected'); options.stateCallback('speaking') })
  expect(container.textContent).toContain('Waiting for Dost’s words…')
  expect(scrollTo).toHaveBeenCalled()
})

it('ends immediately on offline even when SDK stop never settles', async () => {
  const options = await call()
  await act(async () => options.stateCallback('connected'))
  sdk.stop.mockImplementation(() => new Promise<void>(() => {}))
  await act(async () => window.dispatchEvent(new Event('offline')))
  expect(status()).toBe('Call ended')
  expect(Array.from(container.querySelectorAll('button')).some((b) => b.textContent?.includes('Call again'))).toBe(true)
  expect(sdk.stop).toHaveBeenCalled()
  act(() => root.unmount())
  root = createRoot(container)
})

it('offers Call again after a disconnect', async () => {
  const onAgain = vi.fn()
  await act(async () => root.render(<DostLive user={ME} onClose={onClose} onAgain={onAgain} />))
  await act(async () => vi.waitFor(() => expect(sdk.options).not.toBeNull()))
  const options = sdk.options as Options
  await act(async () => {
    options.stateCallback('connected')
    await sdk.drop()
  })
  const again = Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes('Call again'))
  const close = Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes('Close'))
  expect(again).toBeTruthy()
  close!.focus()
  const forward = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Tab' })
  container.querySelector('[role=dialog]')!.dispatchEvent(forward)
  expect(forward.defaultPrevented).toBe(true)
  expect(document.activeElement).toBe(again)
  const backward = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Tab', shiftKey: true })
  container.querySelector('[role=dialog]')!.dispatchEvent(backward)
  expect(document.activeElement).toBe(close)
  act(() => again!.click())
  expect(onAgain).toHaveBeenCalledOnce()
  expect(sdk.stop).toHaveBeenCalled()
})

it('offers Call again after Dost ends the call', async () => {
  await call()
  const options = sdk.options as Options
  await act(async () => options.endCallback())
  expect(status()).toContain('Call ended')
  expect(Array.from(container.querySelectorAll('button')).some((b) => b.textContent?.includes('Call again'))).toBe(true)
  expect(sdk.stop).toHaveBeenCalled()
})

it('stays ended when the network drops before the call connects', async () => {
  const options = await call()
  await act(async () => void window.dispatchEvent(new Event('offline')))
  expect(status()).toBe('Call ended')
  await act(async () => options.stateCallback('connected'))
  expect(status()).toBe('Call ended')
  expect(sdk.stop).toHaveBeenCalled()
})

it('says so in plain words when the daily calls are used up', async () => {
  sdk.start = async () => {
    throw Object.assign(new Error('Rate limit exceeded. {"error":{}}'), { name: 'RateLimitError' })
  }
  await call()
  expect(alertText()).toContain('a lot of calls')
})
