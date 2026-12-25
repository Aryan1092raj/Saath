// @vitest-environment jsdom
import '../test/failOnConsole'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { careGlow, PRINT_BINS } from '../three/depth'
import { CareLantern } from './CareLantern'
import { GuideArt } from './GuideArt'
import { LetterEnvelope } from './LetterEnvelope'
import { MemoryCapsule } from './MemoryCapsule'
import { Motes } from './Motes'
import { usePrintBins, VoicePrint, type PrintState } from './VoicePrint'
import { VoiceDisc } from './VoiceDisc'
import { VoiceOrb } from './VoiceOrb'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root

function media(reduced: boolean) {
  window.matchMedia = vi.fn((q: string) => ({ matches: reduced && q.includes('reduce') })) as unknown as typeof window.matchMedia
}

beforeEach(() => {
  media(false)
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

const $ = (sel: string) => container.querySelector(sel) as HTMLElement | null

describe('letter envelope', () => {
  it('draws the CSS envelope for its pose, with four flaps and the seal', () => {
    act(() => root.render(<LetterEnvelope pose="sealing" written={0.4} />))
    expect($('.env-fallback')?.dataset.pose).toBe('sealing')
    expect(container.querySelectorAll('.env-flap')).toHaveLength(4)
    expect($('.env-seal')).not.toBeNull()
    expect($('.env-fallback')?.style.getPropertyValue('--written')).toBe('0.400')
  })

  it('follows the pose as it changes and clamps how much is written', () => {
    act(() => root.render(<LetterEnvelope pose="open" written={3} />))
    expect($('.letter-scene')?.dataset.pose).toBe('open')
    expect($('.env-fallback')?.style.getPropertyValue('--written')).toBe('1.000')
    act(() => root.render(<LetterEnvelope pose="sent" />))
    expect($('.env-fallback')?.dataset.pose).toBe('sent')
    expect($('.letter-scene')?.getAttribute('aria-label')).toContain('flying off')
  })

  it('is focusable, labelled, and tilts with the arrow keys', () => {
    act(() => root.render(<LetterEnvelope pose="rest" />))
    const box = $('.letter-scene')!
    expect(box.tabIndex).toBe(0)
    expect(box.getAttribute('role')).toBe('button')
    expect(box.getAttribute('aria-label')).toMatch(/sealed envelope.*arrow keys/)
    expect(box.dataset.cursor).toBe('Open')
    act(() => {
      box.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    })
    expect(parseFloat(box.style.getPropertyValue('--orbit-yaw'))).toBeGreaterThan(0)
  })

  it('opens and closes on a click or Enter, but only while sealed', () => {
    act(() => root.render(<LetterEnvelope pose="rest" />))
    const box = $('.letter-scene')!
    act(() => box.click())
    expect(box.dataset.pose).toBe('open')
    act(() => void box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
    expect(box.dataset.pose).toBe('rest')
    act(() => box.click())
    act(() => root.render(<LetterEnvelope pose="sent" />))
    act(() => box.click())
    expect(box.dataset.pose).toBe('sent')
    act(() => root.render(<LetterEnvelope pose="rest" />))
    expect(box.dataset.pose).toBe('rest')
  })
})

describe('care lantern', () => {
  it('maps the open note count to its glow and label', () => {
    act(() => root.render(<CareLantern open={3} />))
    const box = $('.care-lantern')!
    expect(box.style.getPropertyValue('--glow')).toBe(String(careGlow(3)))
    expect(box.getAttribute('aria-label')).toContain('glowing for 3 open notes')
    expect(box.dataset.clear).toBeUndefined()
    expect(container.querySelectorAll('.lantern-spark')).toHaveLength(5)
  })

  it('rests dimly when there is nothing to follow up, and glows brighter with more', () => {
    act(() => root.render(<CareLantern open={0} />))
    const calm = parseFloat($('.care-lantern')!.style.getPropertyValue('--glow'))
    expect($('.care-lantern')?.dataset.clear).toBe('true')
    expect($('.care-lantern')?.getAttribute('aria-label')).toContain('nothing to follow up')
    act(() => root.render(<CareLantern open={1} />))
    expect($('.care-lantern')?.getAttribute('aria-label')).toContain('1 open note.')
    act(() => root.render(<CareLantern open={9} />))
    expect(parseFloat($('.care-lantern')!.style.getPropertyValue('--glow'))).toBeGreaterThan(calm)
  })

  it('takes keyboard focus and turns with the arrow keys', () => {
    act(() => root.render(<CareLantern open={2} />))
    const box = $('.care-lantern')!
    expect(box.tabIndex).toBe(0)
    act(() => {
      box.focus()
      box.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }))
    })
    expect(parseFloat(box.style.getPropertyValue('--orbit-yaw'))).toBeLessThan(0)
  })
})

function BinsProbe({ state, progress, level, out }: { state: PrintState; progress: number; level: number; out: { bins?: Float32Array } }) {
  out.bins = usePrintBins(state, progress, () => level)
  return null
}

describe('voiceprint', () => {
  beforeEach(() => {
    // drive the sweep from progress updates alone, as browsers without rAF do
    vi.stubGlobal('requestAnimationFrame', undefined)
  })

  it('writes the mic level round the ring as the recording runs', () => {
    const out: { bins?: Float32Array } = {}
    act(() => root.render(<BinsProbe state="recording" progress={0} level={0.25} out={out} />))
    expect(out.bins).toHaveLength(PRINT_BINS)
    act(() => root.render(<BinsProbe state="recording" progress={0.5} level={0.25} out={out} />))
    expect(out.bins![0]).toBe(0.5)
    expect(out.bins![PRINT_BINS / 2 - 1]).toBe(0.5)
    expect(out.bins![PRINT_BINS - 1]).toBe(0)
  })

  it('keeps the shape when done, and clears it for a new take', () => {
    const out: { bins?: Float32Array } = {}
    act(() => root.render(<BinsProbe state="recording" progress={0} level={1} out={out} />))
    act(() => root.render(<BinsProbe state="recording" progress={1} level={1} out={out} />))
    act(() => root.render(<BinsProbe state="done" progress={0} level={0} out={out} />))
    expect(out.bins!.every((v) => v === 1)).toBe(true)
    act(() => root.render(<BinsProbe state="idle" progress={0} level={0} out={out} />))
    expect(out.bins!.every((v) => v === 0)).toBe(true)
  })

  it('draws the SVG ring from the same levels and marks the finished state', () => {
    act(() => root.render(<VoicePrint state="recording" progress={0} getLevel={() => 1} />))
    const flat = $('.print-shape')!.getAttribute('d')
    act(() => root.render(<VoicePrint state="recording" progress={0.5} getLevel={() => 1} />))
    expect($('.print-shape')!.getAttribute('d')).not.toBe(flat)
    act(() => root.render(<VoicePrint state="done" progress={0} getLevel={() => 0} />))
    expect($('.voiceprint')?.dataset.state).toBe('done')
    expect($('.voiceprint')?.getAttribute('aria-hidden')).toBe('true')
  })
})

describe('guide art', () => {
  it('shows the step drawing as its fallback and names the vignette', () => {
    act(() =>
      root.render(
        <GuideArt step={2}>
          <svg className="guide-art" />
        </GuideArt>,
      ),
    )
    expect($('.guide-scene')?.dataset.vignette).toBe('code')
    expect($('.guide-scene .guide-art')).not.toBeNull()
    expect($('.guide-scene')?.getAttribute('aria-hidden')).toBe('true')
  })
})

describe('voice disc', () => {
  it('falls back to the CSS record, coloured for who sent it', () => {
    act(() => root.render(<VoiceDisc mine />))
    expect($('.voice-disc .note-disc.mine')).not.toBeNull()
    expect(container.querySelectorAll('.note-disc-ring i')).toHaveLength(12)
    act(() => root.render(<VoiceDisc mine={false} />))
    expect($('.note-disc.mine')).toBeNull()
  })
})

describe('memory capsule', () => {
  it('falls back to two CSS halves and a glow, timed with the capsule', () => {
    act(() => root.render(<MemoryCapsule />))
    expect(container.querySelectorAll('.capsule-half')).toHaveLength(2)
    expect($('.capsule-glow')).not.toBeNull()
    expect($('.memory-capsule')?.style.getPropertyValue('--open-at')).toBe('1.1s')
  })

  it('lets the summary keep its burst in CSS when the capsule has the canvas', () => {
    act(() => root.render(<Motes burst flat />))
    expect(container.querySelectorAll('.burst-fallback i')).toHaveLength(18)
  })
})

describe('call room orb rings', () => {
  it('ripples only while the other person speaks, and only where asked', () => {
    act(() => root.render(<VoiceOrb mode="them" rings />))
    expect(container.querySelectorAll('.orb-ring')).toHaveLength(2)
    act(() => root.render(<VoiceOrb mode="you" rings />))
    expect(container.querySelectorAll('.orb-ring')).toHaveLength(0)
    act(() => root.render(<VoiceOrb mode="them" />))
    expect(container.querySelectorAll('.orb-ring')).toHaveLength(0)
  })
})

describe('reduced motion', () => {
  it('still draws every fallback, with nothing that needs motion to make sense', () => {
    media(true)
    act(() =>
      root.render(
        <>
          <LetterEnvelope pose="open" />
          <CareLantern open={2} />
          <MemoryCapsule />
        </>,
      ),
    )
    expect($('.env-fallback')).not.toBeNull()
    expect($('.lantern-fallback')).not.toBeNull()
    expect($('.capsule-fallback')).not.toBeNull()
  })
})
