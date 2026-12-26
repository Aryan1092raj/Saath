// @vitest-environment jsdom
import '../test/failOnConsole'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Recorder } from '../audio/recorder'
import { HoldToTalk } from './HoldToTalk'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root

function fakeRecorder() {
  return {
    onLevel: null as ((l: number) => void) | null,
    start: vi.fn(async () => undefined),
    stop: vi.fn(async () => ({ blob: new Blob(['x']), seconds: 2 })),
    cancel: vi.fn(),
    close: vi.fn(),
  }
}

const key = (type: 'keydown' | 'keyup', target: EventTarget = document.body) =>
  act(async () => {
    target.dispatchEvent(new KeyboardEvent(type, { code: 'Space', key: ' ', bubbles: true, cancelable: true }))
  })

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  vi.stubGlobal('requestAnimationFrame', () => 1)
  vi.stubGlobal('cancelAnimationFrame', () => undefined)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

async function mount(rec: ReturnType<typeof fakeRecorder>, extra?: React.ReactNode, wrapHidden = false) {
  const onRecorded = vi.fn()
  const ui = (
    <>
      {extra}
      <div hidden={wrapHidden}>
        <HoldToTalk
          recorder={rec as unknown as Recorder}
          label="Hold to talk"
          onRecorded={onRecorded}
          onTooShort={() => undefined}
          onError={() => undefined}
        />
      </div>
    </>
  )
  await act(async () => root.render(ui))
  return onRecorded
}

describe('HoldToTalk and the Space key', () => {
  it('records while Space is held on the page', async () => {
    const now = vi.spyOn(performance, 'now').mockReturnValue(0)
    const rec = fakeRecorder()
    const onRecorded = await mount(rec)
    await key('keydown')
    expect(rec.start).toHaveBeenCalledTimes(1)
    now.mockReturnValue(2000)
    await key('keyup')
    now.mockRestore()
    expect(rec.stop).toHaveBeenCalledTimes(1)
    expect(onRecorded).toHaveBeenCalledTimes(1)
  })

  it('keeps recording after a quick tap, and sends on the next one', async () => {
    const rec = fakeRecorder()
    const onRecorded = await mount(rec)
    const btn = container.querySelector<HTMLButtonElement>('.talk-btn')!
    btn.setPointerCapture = () => undefined
    const fire = (type: string) =>
      act(async () => {
        btn.dispatchEvent(new MouseEvent(type, { bubbles: true, button: 0 }))
      })
    await fire('pointerdown')
    await fire('pointerup')
    await fire('lostpointercapture')
    expect(rec.stop).not.toHaveBeenCalled()
    await fire('pointerdown')
    await fire('pointerup')
    expect(rec.start).toHaveBeenCalledTimes(1)
    expect(rec.stop).toHaveBeenCalledTimes(1)
    expect(onRecorded).toHaveBeenCalledTimes(1)
  })

  it('starts on the first tap after the microphone failed to open', async () => {
    const rec = fakeRecorder()
    let refuse!: (err: Error) => void
    vi.mocked(rec.start).mockImplementationOnce(() => new Promise((_, no) => (refuse = no)))
    await mount(rec)
    await key('keydown')
    await key('keyup')
    await act(async () => refuse(new Error('denied')))
    await key('keydown')
    expect(rec.start).toHaveBeenCalledTimes(2)
  })

  it('leaves Space to another focused button', async () => {
    const rec = fakeRecorder()
    await mount(rec, <button type="button">End call</button>)
    const other = container.querySelector('button')!
    const down = new KeyboardEvent('keydown', { code: 'Space', key: ' ', bubbles: true, cancelable: true })
    await act(async () => {
      other.dispatchEvent(down)
    })
    expect(rec.start).not.toHaveBeenCalled()
    expect(down.defaultPrevented).toBe(false)
  })

  it('does nothing while the button is hidden under a page', async () => {
    const rec = fakeRecorder()
    await mount(rec, null, true)
    await key('keydown')
    expect(rec.start).not.toHaveBeenCalled()
  })

  it('does nothing while a dialog is open over it', async () => {
    const rec = fakeRecorder()
    await mount(
      rec,
      <div role="dialog" aria-modal="true">
        <p>Ready to talk?</p>
      </div>,
    )
    await key('keydown')
    expect(rec.start).not.toHaveBeenCalled()
  })
})
