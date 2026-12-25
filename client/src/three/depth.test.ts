import '../test/failOnConsole'
import { describe, expect, it } from 'vitest'
import {
  CAPSULE,
  GUIDE_VIGNETTES,
  LETTER_STOPS,
  PRINT_BINS,
  capsuleTimeline,
  careBreath,
  careGlow,
  demoPrint,
  letterPoseFor,
  letterShape,
  printPath,
  shapeLevel,
  stepLetter,
  vignetteFor,
  writeLevel,
} from './depth'

describe('letter pose', () => {
  it('follows the writing phase on the write tab', () => {
    expect(letterPoseFor('write', 'pick', null)).toBe('rest')
    expect(letterPoseFor('write', 'ready', null)).toBe('open')
    expect(letterPoseFor('write', 'recording', null)).toBe('open')
    expect(letterPoseFor('write', 'review', null)).toBe('open')
    expect(letterPoseFor('write', 'sending', null)).toBe('sealing')
    expect(letterPoseFor('write', 'sent', null)).toBe('sent')
  })

  it('opens for an opened letter in the inbox or sent list, otherwise waits sealed', () => {
    expect(letterPoseFor('inbox', 'pick', null)).toBe('rest')
    expect(letterPoseFor('inbox', 'pick', 9)).toBe('open')
    expect(letterPoseFor('sent', 'sending', 3)).toBe('open')
  })
})

describe('letter timeline', () => {
  it('moves toward the pose at a steady speed and stops on it', () => {
    let p = LETTER_STOPS.open
    p = stepLetter(p, 'sealing', 0.1)
    expect(p).toBeCloseTo(0.17)
    for (let i = 0; i < 40; i++) p = stepLetter(p, 'sealing', 0.1)
    expect(p).toBe(2)
    expect(stepLetter(p, 'sent', 0.1)).toBeGreaterThan(2)
  })

  it('never flies back: a new pose after sending starts from a fresh envelope', () => {
    expect(stepLetter(3, 'open', 0.016)).toBeCloseTo(2 - 1.7 * 0.016)
    expect(stepLetter(3, 'rest', 0.016)).toBe(2)
    expect(stepLetter(3, 'sent', 0.016)).toBe(3)
  })

  it('lands on the pose at once in reduced motion, and survives bad input', () => {
    expect(stepLetter(0, 'sent', 0.016, true)).toBe(3)
    expect(stepLetter(Number.NaN, 'open', 0.016)).toBe(0)
    expect(stepLetter(1, 'open', 5)).toBeCloseTo(1 - 1.7 * 0.1)
  })

  it('folds the sides first, then closes the flap, then flies', () => {
    expect(letterShape(0)).toEqual({ fold: 0, flap: 0, fly: 0 })
    const half = letterShape(0.5)
    expect(half.fold).toBeCloseTo(0.5)
    expect(half.flap).toBe(0)
    const sealed = letterShape(2)
    expect(sealed).toEqual({ fold: 1, flap: 1, fly: 0 })
    expect(letterShape(2.5).fly).toBeCloseTo(0.25)
    expect(letterShape(3).fly).toBe(1)
  })
})

describe('care glow', () => {
  it('is calm when there is nothing to follow up', () => {
    expect(careGlow(0)).toBe(0.18)
    expect(careGlow(-2)).toBe(0.18)
    expect(careGlow(Number.NaN)).toBe(0.18)
  })

  it('rises with open notes, then levels off at 1', () => {
    const glows = [1, 2, 3, 5, 8, 20, 200].map(careGlow)
    expect(glows[0]).toBe(0.4)
    for (let i = 1; i < glows.length; i++) expect(glows[i]).toBeGreaterThanOrEqual(glows[i - 1])
    expect(glows[glows.length - 1]).toBeLessThanOrEqual(1)
    expect(careGlow(20)).toBeGreaterThan(0.95)
    expect(careGlow(2.9)).toBe(careGlow(2))
  })

  it('breathes slower when clear than when busy', () => {
    expect(careBreath(0)).toBeGreaterThan(careBreath(6))
    expect(careBreath(0)).toBeLessThanOrEqual(6)
    expect(careBreath(100)).toBeGreaterThanOrEqual(3.8)
  })
})

describe('voiceprint', () => {
  it('shapes levels so quiet speech still shows', () => {
    expect(shapeLevel(0)).toBe(0)
    expect(shapeLevel(0.25)).toBe(0.5)
    expect(shapeLevel(1)).toBe(1)
    expect(shapeLevel(4)).toBe(1)
    expect(shapeLevel(-1)).toBe(0)
    expect(shapeLevel(Number.NaN)).toBe(0)
  })

  it('fills every bin the sweep passed, even after a slow frame', () => {
    const bins = new Float32Array(8)
    let at = writeLevel(bins, 0, 0.25, 0.25) // bins 0-1 written, bin 2 follows live
    expect(at).toBe(2)
    expect(Array.from(bins.slice(0, 3))).toEqual([0.5, 0.5, 0.5])
    at = writeLevel(bins, at, 0.75, 1) // a jump: bins 2-5 all get the new level
    expect(at).toBe(6)
    expect(Array.from(bins.slice(2, 6))).toEqual([1, 1, 1, 1])
    expect(bins[7]).toBe(0)
  })

  it('never moves the sweep backwards and stops at the last bin', () => {
    const bins = new Float32Array(8)
    const at = writeLevel(bins, 5, 0.1, 1)
    expect(at).toBe(5)
    expect(writeLevel(bins, 5, 2, 0.04)).toBe(8)
    expect(bins[7]).toBeCloseTo(0.2)
  })

  it('draws a closed ring that starts at 12 o’clock and swells with the level', () => {
    const flat = printPath(new Float32Array(4), 50, 50, 20, 10)
    expect(flat.startsWith('M50.0 30.0')).toBe(true)
    expect(flat.endsWith('Z')).toBe(true)
    expect(flat.match(/[ML]/g)).toHaveLength(4)
    const loud = printPath(Float32Array.from([1, 0, 0, 0]), 50, 50, 20, 10)
    expect(loud.startsWith('M50.0 20.0')).toBe(true)
    // second point: 3 o'clock, clockwise
    expect(loud).toContain('L70.0 50.0')
    expect(printPath([], 0, 0, 1, 1)).toBe('')
  })

  it('has a fixed demo print for the guide, within range', () => {
    const a = demoPrint()
    expect(a).toHaveLength(PRINT_BINS)
    expect(Array.from(a)).toEqual(Array.from(demoPrint()))
    expect(Math.max(...a)).toBeLessThanOrEqual(1)
    expect(Math.min(...a)).toBeGreaterThanOrEqual(0)
    expect(Math.max(...a)).toBeGreaterThan(0.5)
  })
})

describe('guide vignettes', () => {
  it('gives each step its own scene and clamps out-of-range steps', () => {
    expect(GUIDE_VIGNETTES.map((_, i) => vignetteFor(i))).toEqual(['talk', 'print', 'code', 'hold', 'motes'])
    expect(vignetteFor(-3)).toBe('talk')
    expect(vignetteFor(99)).toBe('motes')
    expect(vignetteFor(Number.NaN)).toBe('talk')
  })
})

describe('memory capsule', () => {
  it('stays shut through the burst, opens, then lets the memory out', () => {
    expect(capsuleTimeline(0)).toEqual({ open: 0, emerge: 0 })
    expect(capsuleTimeline(CAPSULE.openAt).open).toBe(0)
    const mid = capsuleTimeline(CAPSULE.openAt + CAPSULE.openFor / 2)
    expect(mid.open).toBeCloseTo(0.5)
    expect(capsuleTimeline(CAPSULE.emergeAt).emerge).toBe(0)
    expect(capsuleTimeline(10)).toEqual({ open: 1, emerge: 1 })
    expect(CAPSULE.emergeAt).toBeGreaterThan(CAPSULE.openAt)
  })

  it('is already open in reduced motion', () => {
    expect(capsuleTimeline(0, true)).toEqual({ open: 1, emerge: 1 })
    expect(capsuleTimeline(Number.NaN)).toEqual({ open: 0, emerge: 0 })
  })
})
