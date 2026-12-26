// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { ClipQueue } from './player'

afterEach(() => vi.restoreAllMocks())

it('tries a failed line once more, then reports it and plays the next', async () => {
  const played: string[] = []
  let el!: HTMLMediaElement
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined)
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(function (this: HTMLMediaElement) {
    el = this
    played.push(this.src.split('/').pop()!)
    return Promise.resolve()
  })
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:x/silent', revokeObjectURL: () => undefined }))
  const q = new ClipQueue()
  const onError = vi.fn()
  q.onError = onError
  await q.unlock()
  q.enqueue({ key: 1, url: 'http://x/a.wav' })
  q.enqueue({ key: 2, url: 'http://x/b.wav' })
  el.dispatchEvent(new Event('error'))
  expect(onError).not.toHaveBeenCalled()
  el.dispatchEvent(new Event('error'))
  expect(onError).toHaveBeenCalledTimes(1)
  expect(played.slice(1)).toEqual(['a.wav', 'a.wav', 'b.wav'])
  vi.unstubAllGlobals()
})

it("reads a line with the phone's voice when it has no audio, then goes on", async () => {
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined)
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:x/silent', revokeObjectURL: () => undefined }))
  const spoken: { text: string; lang: string; onend?: () => void }[] = []
  vi.stubGlobal('SpeechSynthesisUtterance', class { lang = ''; constructor(readonly text: string) {} })
  vi.stubGlobal('speechSynthesis', { getVoices: () => [{ lang: 'hi_IN' }], speak: (u: never) => spoken.push(u), cancel: vi.fn() })
  const q = new ClipQueue()
  const keys: unknown[] = []
  q.onChange = (key) => keys.push(key)
  q.onError = vi.fn()
  await q.unlock()
  q.enqueue({ key: 1, url: null, say: { text: 'नमस्ते', language: 'hi-IN' } })
  q.enqueue({ key: 2, url: null, say: { text: 'வணக்கம்', language: 'ta-IN' } }) // no Tamil voice here
  expect(spoken.map((u) => [u.text, u.lang])).toEqual([['नमस्ते', 'hi-IN']])
  expect(q.onError).not.toHaveBeenCalled()
  spoken[0].onend!()
  expect(q.onError).toHaveBeenCalledTimes(1)
  expect(keys).toEqual([null, 1, 2, null])
  vi.unstubAllGlobals()
})
