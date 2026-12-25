// @vitest-environment jsdom
import '../test/failOnConsole'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { setFetcher } from '../lib/api'
import { AiVoice } from './AiVoice'
import { VoiceCheck } from './VoiceCheck'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  setFetcher((...args) => fetch(...args))
})

const input = () => container.querySelector('input[type="file"]') as HTMLInputElement
const live = () => container.querySelector('[aria-live="polite"]')!.textContent

async function pick() {
  Object.defineProperty(input(), 'files', { value: [new File(['RIFF'], 'a.wav')], configurable: true })
  await act(async () => {
    input().dispatchEvent(new Event('change', { bubbles: true }))
    await new Promise((r) => setTimeout(r, 0))
  })
}

it.each([
  ['watermarked', 'This clip was made with Sarvam voice cloning.'],
  ['not_detected', 'No Sarvam watermark was found. This does not prove that a real person is speaking.'],
  ['inconclusive', 'There was not enough to tell. Try a clip longer than 5 seconds.'],
])('explains %s', async (verdict, text) => {
  setFetcher(async () => json(200, { verdict, analysed_seconds: 6 }))
  await act(async () => root.render(<VoiceCheck />))
  await pick()
  expect(live()).toBe(text)
})

it('is disabled while checking, then shows the server message for a long clip', async () => {
  let answer = (_: Response) => {}
  setFetcher(() => new Promise<Response>((r) => (answer = r)))
  await act(async () => root.render(<VoiceCheck />))
  await pick()
  expect(input().disabled).toBe(true)
  expect(container.querySelector('button')!.disabled).toBe(true)
  await act(async () => {
    answer(json(400, { error: { code: 'audio_too_long', message: 'Clip is 130.0 s; the limit is 120 s' } }))
    await new Promise((r) => setTimeout(r, 0))
  })
  expect(container.querySelector('[role="alert"]')?.textContent).toContain('the limit is 120 s')
  expect(input().disabled).toBe(false)
})

it('labels cloned audio as an AI voice and leaves Bulbul alone', async () => {
  await act(async () => root.render(<AiVoice voice="cloned" />))
  expect(container.textContent).toBe('AI voice, watermarked by Sarvam')
  await act(async () => root.render(<AiVoice voice="bulbul" />))
  expect(container.textContent).toBe('')
})
