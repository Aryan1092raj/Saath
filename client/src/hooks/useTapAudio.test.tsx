// @vitest-environment jsdom
import '../test/failOnConsole'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useTapAudio } from './useTapAudio'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

class FakeAudio {
  static made: FakeAudio[] = []
  static refuse: string | null = null
  onended: (() => void) | null = null
  onerror: (() => void) | null = null
  plays: string[] = []
  pause = vi.fn()
  constructor(public src: string) {
    FakeAudio.made.push(this)
  }
  play() {
    this.plays.push(this.src)
    if (FakeAudio.refuse && !this.src.startsWith('data:')) return Promise.reject(new DOMException('no', FakeAudio.refuse))
    return Promise.resolve()
  }
}

let root: Root
let clip: ReturnType<typeof useTapAudio<string>>
const problem = vi.fn()

function Screen() {
  clip = useTapAudio<string>(problem)
  return null
}

beforeEach(() => {
  FakeAudio.made = []
  FakeAudio.refuse = null
  problem.mockClear()
  vi.stubGlobal('Audio', FakeAudio)
  root = createRoot(document.createElement('div'))
  act(() => root.render(<Screen />))
})
afterEach(() => {
  act(() => root.unmount())
  vi.unstubAllGlobals()
})

function slowFetch() {
  let arrive!: (src: string | null) => void
  const src = () => new Promise<string | null>((r) => (arrive = r))
  return { src, arrive: (s: string | null) => act(async () => arrive(s)) }
}

it('plays inside the tap, then the fetched clip on the same element', async () => {
  const voice = slowFetch()
  act(() => void clip.play('a', voice.src))
  // Before the server answers: iPhones refuse any sound first started later than this.
  expect(FakeAudio.made).toHaveLength(1)
  expect(FakeAudio.made[0].plays[0]).toMatch(/^data:audio\/wav/)
  expect(clip.playing).toBeNull()
  await voice.arrive('/voice.wav')
  expect(FakeAudio.made).toHaveLength(1)
  expect(FakeAudio.made[0].plays[1]).toBe('/voice.wav')
  expect(clip.playing).toBe('a')
  act(() => FakeAudio.made[0].onended?.())
  expect(clip.playing).toBeNull()
})

it('never starts a clip that arrives after leaving the screen', async () => {
  const voice = slowFetch()
  act(() => void clip.play('a', voice.src))
  act(() => root.render(null))
  await voice.arrive('/voice.wav')
  expect(FakeAudio.made[0].plays).toHaveLength(1)
})

it('says so when the browser blocks the sound', async () => {
  FakeAudio.refuse = 'NotAllowedError'
  await act(async () => clip.play('a', '/voice.wav'))
  expect(problem).toHaveBeenCalledWith('Your browser blocked the sound. Tap again to hear it.')
  expect(clip.playing).toBeNull()
})

it('stays quiet when one clip replaces another', async () => {
  FakeAudio.refuse = 'AbortError'
  act(() => void clip.play('a', '/one.wav'))
  FakeAudio.refuse = null
  await act(async () => clip.play('b', '/two.wav'))
  expect(problem).not.toHaveBeenCalled()
  expect(clip.playing).toBe('b')
})
