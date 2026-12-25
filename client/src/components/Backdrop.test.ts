// @vitest-environment jsdom
import '../test/failOnConsole'
import { describe, expect, it } from 'vitest'
import { isEmptyBackground } from './Backdrop'

describe('tap ripples land only on empty background', () => {
  it('ignores controls, cards and text, and accepts the bare page', () => {
    document.body.innerHTML = `
      <div class="app"><main class="shell"><div class="screen">
        <div class="gap"></div>
        <div class="card"><div class="inner"></div></div>
        <p class="copy">words</p>
        <button><span class="label">Go</span></button>
        <div role="group" class="stage"></div>
      </div></main></div>`
    const q = (sel: string) => document.querySelector(sel)
    expect(isEmptyBackground(q('.gap'))).toBe(true)
    expect(isEmptyBackground(q('.screen'))).toBe(true)
    expect(isEmptyBackground(document.body)).toBe(true)
    expect(isEmptyBackground(q('.inner'))).toBe(false)
    expect(isEmptyBackground(q('.copy'))).toBe(false)
    expect(isEmptyBackground(q('.label'))).toBe(false)
    expect(isEmptyBackground(q('.stage'))).toBe(false)
    expect(isEmptyBackground(null)).toBe(false)
  })
})
