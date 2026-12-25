import '../test/failOnConsole'
import { describe, expect, it } from 'vitest'
import { ribbonDots } from './Decor'

const spec = { from: [83, 92], ctrl: [160, 4], to: [237, 92], cols: 30, rows: 7, width: 15, maxR: 2.7 } as const

describe('halftone ribbon', () => {
  const dots = ribbonDots({ ...spec, from: [...spec.from], ctrl: [...spec.ctrl], to: [...spec.to] })

  it('lays out dots inside the bridge picture', () => {
    expect(dots.length).toBeGreaterThan(100)
    for (const d of dots) {
      expect(d.x).toBeGreaterThan(60)
      expect(d.x).toBeLessThan(260)
      expect(d.y).toBeGreaterThan(0)
      expect(d.y).toBeLessThan(140)
      expect(d.r).toBeGreaterThan(0)
      expect(d.r).toBeLessThanOrEqual(spec.maxR)
    }
  })

  it('makes the centre of the ribbon its biggest dots', () => {
    const biggest = dots.reduce((a, b) => (b.r > a.r ? b : a))
    expect(Math.abs(biggest.x - 160)).toBeLessThan(8)
    expect(biggest.r).toBeGreaterThan(spec.maxR * 0.95)
  })

  it('shrinks dots toward the edges of the ribbon', () => {
    const mid = ribbonDots({ from: [0, 0], ctrl: [50, 0], to: [100, 0], cols: 3, rows: 5, width: 10, maxR: 3 }).filter(
      (d) => Math.abs(d.x - 50) < 0.01,
    )
    const byOffset = [...mid].sort((a, b) => Math.abs(a.y) - Math.abs(b.y))
    expect(byOffset[0].r).toBeGreaterThan(byOffset.at(-1)!.r)
  })
})
