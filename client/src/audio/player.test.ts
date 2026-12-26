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
