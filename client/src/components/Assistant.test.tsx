// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { assistantApi, type AssistantAction } from '../lib/assistantApi'
import { lettersApi } from '../lib/careApi'
import * as elder from '../lib/elderApi'
import { Assistant } from './Assistant'

const user = { id: 1, name: 'Aryan', language: 'en-IN', voice_id: null } as never
const answer = (action: AssistantAction | null, reply = '') => ({ heard: 'x', reply, action, provider: 'gemini' })

describe('Assistant', () => {
  let root: Root
  let box: HTMLDivElement
  const onOpenPage = vi.fn()
  const onEnterCall = vi.fn()

  const button = (name: string) =>
    [...box.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') ?? b.textContent)?.trim() === name)
  const type = (el: HTMLInputElement | HTMLTextAreaElement, value: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')!.set!.call(el, value)
      el.dispatchEvent(new Event('input', { bubbles: true }))
    })
  const ask = async (text: string) => {
    await type(box.querySelector('input')!, text)
    await act(async () => button('Ask')!.click())
  }
  const onCallDost = vi.fn(async () => undefined)
  const show = async () => {
    await act(async () =>
      root.render(<Assistant user={user} onOpenPage={onOpenPage} onEnterCall={onEnterCall} onRinging={vi.fn()} onCallDost={onCallDost} />),
    )
  }

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    box = document.body.appendChild(document.createElement('div'))
    root = createRoot(box)
    vi.spyOn(assistantApi, 'enabled').mockResolvedValue(true)
  })
  afterEach(async () => {
    await act(async () => root.unmount())
    box.remove()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    onOpenPage.mockReset()
    onEnterCall.mockReset()
  })

  it('stays hidden when the server has no key for it', async () => {
    vi.mocked(assistantApi.enabled).mockResolvedValue(false)
    await show()
    expect(box.innerHTML).toBe('')
  })

  it('opens a page at once', async () => {
    vi.spyOn(assistantApi, 'ask').mockResolvedValue(answer({ type: 'open_page', page: 'history' }))
    await show()
    await act(async () => button('Ask Saath')!.click())
    await ask('show my calls')
    expect(onOpenPage).toHaveBeenCalledWith('history')
  })

  it.each(['wishes', 'care', 'memory-book', 'guide', 'faq'] as const)('opens %s from Ask Saath', async (page) => {
    vi.spyOn(assistantApi, 'ask').mockResolvedValue(answer({ type: 'open_page', page }))
    await show()
    await act(async () => button('Ask Saath')!.click())
    await ask(`open ${page}`)
    expect(onOpenPage).toHaveBeenCalledWith(page)
  })

  it('rings nobody until the user says so', async () => {
    vi.spyOn(assistantApi, 'ask').mockResolvedValue(answer({ type: 'call_person', person_id: 2, name: 'Nani' }))
    const ring = vi.spyOn(elder, 'callAndRing').mockResolvedValue({ code: 'ABC234', ring: null, ringError: null })
    await show()
    await act(async () => button('Ask Saath')!.click())
    await ask('call nani')
    expect(box.textContent).toContain('Call Nani now?')
    expect(ring).not.toHaveBeenCalled()
    await act(async () => button('Call')!.click())
    expect(ring).toHaveBeenCalledWith(1, 2)
    expect(onEnterCall).toHaveBeenCalledWith('ABC234')
  })

  it('sends the letter as the user changed it, and keeps it when sending fails', async () => {
    vi.spyOn(assistantApi, 'ask').mockResolvedValue(answer({ type: 'write_letter', person_id: 2, name: 'Nani', text: 'Dear Nani' }))
    const send = vi.spyOn(lettersApi, 'sendTyped').mockRejectedValueOnce(new Error('down')).mockResolvedValue({} as never)
    await show()
    await act(async () => button('Ask Saath')!.click())
    await ask('write to nani')
    await type(box.querySelector('textarea')!, 'Dear Nani, I am well.')
    await act(async () => button('Send')!.click())
    expect(box.querySelector('textarea')!.value).toBe('Dear Nani, I am well.')
    await act(async () => button('Send')!.click())
    expect(send).toHaveBeenLastCalledWith(1, 2, 'Dear Nani, I am well.', expect.any(String))
    expect(send.mock.calls[1][3]).toBe(send.mock.calls[0][3])
    expect(box.textContent).toContain('Sent to Nani.')
    expect(box.querySelector('textarea')).toBeNull()
  })

  it('slides away on scroll down on narrow screens and returns on scroll up or pause at an edge', async () => {
    vi.useFakeTimers()
    const origMatchMedia = window.matchMedia
    window.matchMedia = vi.fn().mockReturnValue({
      matches: true,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }) as unknown as typeof window.matchMedia
    Object.defineProperty(window, 'innerHeight', { value: 600, configurable: true })
    Object.defineProperty(document.documentElement, 'scrollHeight', { value: 2000, configurable: true })
    Object.defineProperty(window, 'scrollY', { value: 0, writable: true, configurable: true })
    try {
      await show()
      const btn = button('Ask Saath')!
      expect(btn.classList.contains('is-away')).toBe(false)

      await act(async () => {
        Object.defineProperty(window, 'scrollY', { value: 300, writable: true, configurable: true })
        window.dispatchEvent(new Event('scroll'))
      })
      expect(btn.classList.contains('is-away')).toBe(true)

      await act(async () => {
        Object.defineProperty(window, 'scrollY', { value: 200, writable: true, configurable: true })
        window.dispatchEvent(new Event('scroll'))
      })
      expect(btn.classList.contains('is-away')).toBe(false)

      // Reach the bottom scrolling down: hidden while moving, back after 1s paused at the bottom.
      await act(async () => {
        Object.defineProperty(window, 'scrollY', { value: 1400, writable: true, configurable: true })
        window.dispatchEvent(new Event('scroll'))
      })
      expect(btn.classList.contains('is-away')).toBe(true)
      await act(async () => {
        vi.advanceTimersByTime(1000)
      })
      expect(btn.classList.contains('is-away')).toBe(false)
    } finally {
      window.matchMedia = origMatchMedia
      vi.useRealTimers()
    }
  })
})
