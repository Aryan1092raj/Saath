// @vitest-environment jsdom
import '../test/failOnConsole'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { dostLiveApi } from '../lib/dostLiveApi'
import { DostLive } from './DostLive'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

interface Options {
  startCallback: () => Promise<void>
  transcriptCallback: (m: { role: string; content: string }) => Promise<void>
}
const sdk = vi.hoisted(() => ({ options: null as unknown, stop: vi.fn(async () => {}) }))

vi.mock('@sarvam/voice-agents-sdk/browser', () => ({
  InteractionType: { CALL: 'call' },
  BrowserAudioInterface: class {},
  ConversationAgent: class {
    constructor(options: unknown) {
      sdk.options = options
    }
    start = async () => {}
    waitForConnect = async () => true
    stop = sdk.stop
  },
}))

it('writes down both sides, shows helplines in danger, and hangs up when closed', async () => {
  Element.prototype.scrollTo ??= () => {}
  vi.spyOn(dostLiveApi, 'check').mockImplementation(async (role) =>
    role === 'user' ? { translation: null, crisis: 'Please call 112 or 14416.' } : { translation: 'Hello', crisis: null },
  )
  const onClose = vi.fn()
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  await act(async () => root.render(<DostLive lang="en-IN" onClose={onClose} />))
  await vi.waitFor(() => expect(sdk.options).not.toBeNull())
  const options = sdk.options as Options

  await act(async () => {
    await options.startCallback()
    await options.transcriptCallback({ role: 'bot', content: 'नमस्ते' })
    await options.transcriptCallback({ role: 'user', content: 'I want.' })
    await options.transcriptCallback({ role: 'user', content: 'I want to die' })
  })
  expect(container.querySelectorAll('p.user')).toHaveLength(1)

  expect(container.querySelector('[role=status]')?.textContent).toContain('listening')
  expect(container.querySelector('p.dost')?.textContent).toBe('Dostनमस्तेHello')
  expect(container.querySelector('p.user')?.textContent).toBe('YouI want to die')
  expect(container.querySelector('[role=alert]')?.textContent).toContain('14416')

  act(() => container.querySelector('button')!.click())
  expect(onClose).toHaveBeenCalled()
  act(() => root.unmount())
  expect(sdk.stop).toHaveBeenCalled()
  container.remove()
})
