/**
 * Geometry for the page backdrop: a wide diagonal halftone ribbon whose dots
 * grow toward a slowly drifting centre line, plus a few twinkling sparkles.
 * Pure functions, no DOM, so they can be tested and reused.
 */

export interface FieldDot {
  x: number
  y: number
  r: number
  /** Colour bucket, 0 (orange end) to buckets - 1 (amber end). */
  c: number
}

export interface RibbonOptions {
  /** Lattice spacing in CSS px. */
  spacing: number
  /** Half-width of the ribbon at rest. */
  halfWidth: number
  /** Largest dot radius, on the centre line. */
  maxR: number
  /** Number of colour buckets along the ribbon. */
  buckets: number
  /** Vertical shift in px (scroll parallax). */
  shift?: number
  /** Bend the centre line toward this point (the cursor); `amount` 0..1 fades it in and out. */
  pull?: { x: number; y: number; amount: number }
}

/** Most the ribbon's centre line moves toward the cursor, in px, and how wide that bend is along it. */
export const PULL = { max: 26, share: 0.32, reach: 190 }

/** Ribbon axis slope: rises gently to the right, about 22 degrees. */
const ANGLE = (-22 * Math.PI) / 180
const DIR: [number, number] = [Math.cos(ANGLE), Math.sin(ANGLE)]
const NRM: [number, number] = [-DIR[1], DIR[0]]

/**
 * Dots of the ribbon at time t (seconds). The lattice stays fixed in ribbon
 * space; only the centre line and width move, so dots swell and shrink in place
 * like a printed halftone instead of sliding around.
 */
export function ribbonField(w: number, h: number, t: number, o: RibbonOptions): FieldDot[] {
  const dots: FieldDot[] = []
  if (w <= 0 || h <= 0) return dots
  const { spacing: s, halfWidth, maxR, buckets } = o
  const ox = w * 0.5
  const oy = h * 0.6 + (o.shift ?? 0)
  const len = Math.hypot(w, h) + 2 * halfWidth
  const cols = Math.ceil(len / s)
  const amp = Math.min(h * 0.16, 120)
  const pad = maxR + 1
  // The cursor in ribbon space: u along the axis, v across it.
  const pull = o.pull && o.pull.amount > 0 ? o.pull : null
  const pu = pull ? (pull.x - ox) * DIR[0] + (pull.y - oy) * DIR[1] : 0
  const pv = pull ? (pull.x - ox) * NRM[0] + (pull.y - oy) * NRM[1] : 0

  for (let i = 0; i <= cols; i++) {
    const u = -len / 2 + i * s
    const k = (i / cols) * Math.PI * 2
    let centre = amp * Math.sin(k * 1.15 + t * 0.22) + amp * 0.45 * Math.sin(k * 2.3 - t * 0.15)
    if (pull) centre += bendToward(centre, u, pu, pv, pull.amount)
    const hw = halfWidth * (0.72 + 0.28 * Math.sin(k * 1.7 + t * 0.12 + 1.3))
    const stagger = i % 2 ? s / 2 : 0
    const vStart = Math.ceil((centre - hw - stagger) / s) * s + stagger
    const c = Math.min(buckets - 1, Math.floor((i / (cols + 1)) * buckets))
    for (let v = vStart; v <= centre + hw; v += s) {
      const d = Math.abs(v - centre) / hw
      if (d >= 1) continue
      const r = maxR * Math.pow(1 - d, 0.9)
      if (r < 0.4) continue
      const x = ox + u * DIR[0] + v * NRM[0]
      const y = oy + u * DIR[1] + v * NRM[1]
      if (x < -pad || x > w + pad || y < -pad || y > h + pad) continue
      dots.push({ x, y, r, c })
    }
  }
  return dots
}

/**
 * How far the centre line at position u moves toward a cursor at (pu, pv) in
 * ribbon space: a share of the gap, fading out along the ribbon, never more
 * than PULL.max px.
 */
export function bendToward(centre: number, u: number, pu: number, pv: number, amount: number): number {
  const along = Math.exp(-(((u - pu) / PULL.reach) ** 2))
  const gap = Math.max(-PULL.max / PULL.share, Math.min(PULL.max / PULL.share, pv - centre))
  return gap * PULL.share * along * Math.max(0, Math.min(1, amount))
}

/** Soft falloff around the cursor: 1 on it, easing to 0 at `radius` and beyond. */
export function pointerFalloff(dist: number, radius: number): number {
  if (!(radius > 0) || !(dist < radius)) return 0
  const k = 1 - (Math.max(0, dist) / radius) ** 2
  return k * k
}

/** A tap on empty background: a ring of bigger dots that spreads out and fades. */
export interface Ripple {
  x: number
  y: number
  /** Start time, seconds (same clock as the draw loop). */
  t0: number
}

export const RIPPLE = { life: 1.5, speed: 560, width: 44 }

/** Ripples still running at time t; older ones are dropped. */
export function liveRipples(list: Ripple[], t: number, life = RIPPLE.life): Ripple[] {
  return list.filter((r) => t - r.t0 >= 0 && t - r.t0 < life)
}

/** How much the ripples lift a dot at (x, y) at time t, 0..1. */
export function rippleBoost(x: number, y: number, list: Ripple[], t: number): number {
  let best = 0
  for (const r of list) {
    const age = t - r.t0
    if (age < 0 || age >= RIPPLE.life) continue
    const radius = age * RIPPLE.speed
    const off = (Math.hypot(x - r.x, y - r.y) - radius) / RIPPLE.width
    const fade = 1 - age / RIPPLE.life
    best = Math.max(best, Math.exp(-off * off) * fade * fade)
  }
  return best
}

export interface Twinkle {
  x: number
  y: number
  size: number
  /** 0 for a 4-point sparkle, 1 for a round dot. */
  kind: 0 | 1
  /** 0 primary, 1 accent. */
  tone: 0 | 1
  phase: number
  speed: number
  base: number
}

/** Small deterministic PRNG so the sparkles land in the same places each visit. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/**
 * Sparkles and dots, mostly in the side margins outside the content column so
 * they never sit behind text; the few inside the column are kept dim.
 */
export function twinkles(w: number, h: number, count: number, contentW: number, top: number, seed = 7): Twinkle[] {
  const rnd = mulberry32(seed)
  const margin = Math.max(48, (w - contentW) / 2)
  const out: Twinkle[] = []
  for (let i = 0; i < count; i++) {
    const inMargin = rnd() < 0.8
    const side = rnd() < 0.5
    const x = inMargin ? (side ? rnd() * margin : w - rnd() * margin) : margin + rnd() * Math.max(0, w - 2 * margin)
    const y = top + rnd() * Math.max(0, h - top)
    const kind: 0 | 1 = rnd() < 0.55 ? 0 : 1
    out.push({
      x,
      y,
      size: kind === 0 ? 7 + rnd() * 9 : 1.6 + rnd() * 1.4,
      kind,
      tone: rnd() < 0.5 ? 0 : 1,
      phase: rnd() * Math.PI * 2,
      speed: 0.5 + rnd() * 0.9,
      base: inMargin ? 0.55 + rnd() * 0.35 : 0.25 + rnd() * 0.15,
    })
  }
  return out
}

/** Twinkle brightness at time t, 0..1; eased so sparkles rest dim and flash briefly. */
export function twinkleAlpha(tw: Twinkle, t: number): number {
  return twinkleAt(tw, t * tw.speed)
}

/**
 * Brightness for an accumulated angle. The backdrop advances each sparkle's
 * angle itself so ones near the cursor can twinkle faster without jumping.
 */
export function twinkleAt(tw: Twinkle, angle: number): number {
  const wave = 0.5 + 0.5 * Math.sin(angle + tw.phase)
  return tw.base * (0.25 + 0.75 * wave * wave)
}

/** Parse #rgb or #rrggbb into [r, g, b]; anything else gives null. */
export function parseHex(value: string): [number, number, number] | null {
  const m = value.trim().match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i)
  if (!m) return null
  const h = m[1].length === 3 ? [...m[1]].map((ch) => ch + ch).join('') : m[1]
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)) as [number, number, number]
}

/** Colour ramp from a to b in n steps, as CSS rgb() strings. */
export function ramp(a: [number, number, number], b: [number, number, number], n: number): string[] {
  return Array.from({ length: n }, (_, i) => {
    const t = n === 1 ? 0 : i / (n - 1)
    const [r, g, bl] = a.map((v, k) => Math.round(v + (b[k] - v) * t))
    return `rgb(${r} ${g} ${bl})`
  })
}
