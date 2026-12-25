/**
 * State and math for the screen scenes (letter, care lantern, voiceprint,
 * guide vignettes, memory capsule) and their CSS/SVG fallbacks. Pure: no
 * three.js and no DOM, so the wrappers use it without loading a 3D chunk.
 */

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v))
const smooth = (x: number) => {
  const t = clamp(x, 0, 1)
  return t * t * (3 - 2 * t)
}

/* ---------- letters: a sheet that folds into an envelope and flies off ---------- */

/** rest: a sealed envelope waiting. open: the sheet laid flat. sealing: folding up. sent: flying off. */
export type LetterPose = 'rest' | 'open' | 'sealing' | 'sent'

export type LetterTab = 'inbox' | 'sent' | 'write'
export type LetterPhase = 'pick' | 'ready' | 'recording' | 'review' | 'sending' | 'sent'

/** What the letter should be doing for the screen's current tab, writing phase and open letter. */
export function letterPoseFor(tab: LetterTab, phase: LetterPhase, openId: number | null): LetterPose {
  if (tab !== 'write') return openId !== null ? 'open' : 'rest'
  switch (phase) {
    case 'ready':
    case 'recording':
    case 'review':
      return 'open'
    case 'sending':
      return 'sealing'
    case 'sent':
      return 'sent'
    default:
      return 'rest'
  }
}

/**
 * One number runs the whole letter: 0 = sheet flat, 1 = sides folded in,
 * 2 = flap closed (sealed), 3 = flown away.
 */
export const LETTER_STOPS: Record<LetterPose, number> = { open: 0, rest: 2, sealing: 2, sent: 3 }

/** Timeline units per second. */
export const LETTER_SPEED = 1.7

/**
 * Moves the letter's timeline toward its pose. A letter that has flown off
 * never flies back: a new pose starts from a fresh sealed envelope instead.
 * Reduced motion lands on the pose at once.
 */
export function stepLetter(p: number, pose: LetterPose, dt: number, instant = false): number {
  const goal = LETTER_STOPS[pose]
  let cur = Number.isFinite(p) ? clamp(p, 0, 3) : goal
  if (goal < 3 && cur > 2.98) cur = 2
  if (instant) return goal
  const step = LETTER_SPEED * clamp(dt, 0, 0.1)
  return cur < goal ? Math.min(goal, cur + step) : Math.max(goal, cur - step)
}

export interface LetterShape {
  /** Side and bottom flaps folded in, 0..1 (eased). */
  fold: number
  /** Top flap closed, 0..1 (eased). */
  flap: number
  /** Flight away, 0..1 (eased in, so it leaves with a swoosh). */
  fly: number
}

export function letterShape(p: number): LetterShape {
  const fly = clamp(p - 2, 0, 1)
  return { fold: smooth(p), flap: smooth(p - 1), fly: fly * fly }
}

/* ---------- care: a lantern that glows brighter with more open notes ---------- */

/** Brightness 0..1 for the number of open care notes: calm when clear, rising quickly, then levelling off. */
export function careGlow(open: number): number {
  const n = Number.isFinite(open) ? Math.max(0, Math.floor(open)) : 0
  if (n === 0) return 0.18
  return +Math.min(1, 0.4 + 0.6 * (1 - Math.exp(-(n - 1) / 3))).toFixed(3)
}

/** Seconds per breath: slow when there is nothing to do, a little quicker with more notes. */
export function careBreath(open: number): number {
  return +(6 - 2.2 * careGlow(open)).toFixed(2)
}

/* ---------- voiceprint: a ring drawn by your mic level over the 12 s sample ---------- */

export const PRINT_BINS = 96

/** Mic level (0..1) to how far the ring pushes out: quiet speech still shows, shouting tops out. */
export function shapeLevel(level: number): number {
  return Math.sqrt(clamp(Number.isFinite(level) ? level : 0, 0, 1))
}

/**
 * Writes the level into the bins the sweep has reached, from the last bin
 * written up to `progress` (0..1 round the ring), so a slow frame leaves no
 * gaps. Returns the next bin to write.
 */
export function writeLevel(bins: Float32Array, from: number, progress: number, level: number): number {
  const n = bins.length
  const to = clamp(Math.floor(clamp(progress, 0, 1) * n), 0, n)
  const v = shapeLevel(level)
  for (let i = Math.max(0, from); i < to; i++) bins[i] = v
  // the bin under the sweep follows the voice live
  if (to < n && to >= from) bins[to] = Math.max(bins[to] * 0.6, v)
  return Math.max(from, to)
}

/** Radius at each bin, for a base radius and how far a full level pushes out. */
export function printRadius(v: number, base: number, amp: number): number {
  return base + amp * clamp(v, 0, 1)
}

/** Closed SVG path of the ring through every bin, starting at 12 o'clock and going clockwise. */
export function printPath(bins: ArrayLike<number>, cx: number, cy: number, base: number, amp: number): string {
  const n = bins.length
  if (n === 0) return ''
  let d = ''
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2 - Math.PI / 2
    const r = printRadius(bins[i], base, amp)
    d += `${i === 0 ? 'M' : 'L'}${(cx + Math.cos(a) * r).toFixed(1)} ${(cy + Math.sin(a) * r).toFixed(1)}`
  }
  return d + 'Z'
}

/** A believable voiceprint for demos (the guide), the same every time. */
export function demoPrint(n = PRINT_BINS): Float32Array {
  const out = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    const t = i / n
    const words = Math.max(0, Math.sin(t * Math.PI * 14) * 0.5 + 0.35)
    const syll = 0.5 + 0.5 * Math.sin(t * Math.PI * 46 + 1.3)
    out[i] = +shapeLevel(words * (0.45 + 0.55 * syll)).toFixed(3)
  }
  return out
}

/* ---------- guide: one small scene per step ---------- */

export const GUIDE_VIGNETTES = ['talk', 'print', 'code', 'hold', 'motes'] as const
export type GuideVignette = (typeof GUIDE_VIGNETTES)[number]

export function vignetteFor(step: number): GuideVignette {
  const i = clamp(Math.floor(Number.isFinite(step) ? step : 0), 0, GUIDE_VIGNETTES.length - 1)
  return GUIDE_VIGNETTES[i]
}

/* ---------- summary: the memory capsule opens after the burst ---------- */

/** Seconds after the page opens: the capsule waits for the burst, opens, then the memory rises out. */
export const CAPSULE = { openAt: 1.1, openFor: 0.9, emergeAt: 1.6, emergeFor: 0.8 } as const

export function capsuleTimeline(t: number, reduced = false): { open: number; emerge: number } {
  if (reduced) return { open: 1, emerge: 1 }
  const s = Number.isFinite(t) ? t : 0
  return {
    open: smooth((s - CAPSULE.openAt) / CAPSULE.openFor),
    emerge: smooth((s - CAPSULE.emergeAt) / CAPSULE.emergeFor),
  }
}
