import { useEffect, useRef, useState } from 'react'
import {
  liveRipples,
  parseHex,
  pointerFalloff,
  ramp,
  ribbonField,
  rippleBoost,
  twinkleAt,
  twinkles,
  type FieldDot,
  type Ripple,
  type Twinkle,
} from './backdropField'

const SPARKLE_PATH = 'M12 0C12.9 7.6 16.4 11.1 24 12 16.4 12.9 12.9 16.4 12 24 11.1 16.4 7.6 12.9 0 12 7.6 11.1 11.1 7.6 12 0Z'
const BUCKETS = 6
const CONTENT_W = 1200
const BAR = 56
/** Dots this close to the cursor (px) swell and brighten; sparkles react a little further out. */
const NEAR = 140
const SPARK_NEAR = 200
/** Brightness steps for lifted dots (each its own path per colour). */
const HOT = 4

/**
 * Things a tap lands on that are not "empty background": controls, content
 * blocks and text. A tap anywhere else sends a ripple through the dots.
 */
export const NOT_BACKGROUND = [
  'a',
  'button',
  'input',
  'textarea',
  'select',
  'label',
  'summary',
  'img',
  'svg',
  'video',
  'figure',
  'canvas:not(.backdrop)',
  '[role]',
  '[tabindex]',
  '[contenteditable]',
  '.card',
  '.panel',
  '.hero-panel',
  '.topbar',
  '.footer',
  'h1',
  'h2',
  'h3',
  'h4',
  'p',
  'li',
  'dt',
  'dd',
].join(',')

export function isEmptyBackground(target: EventTarget | null): boolean {
  return target instanceof Element && !target.closest(NOT_BACKGROUND)
}

interface Look {
  dots: string[]
  tones: [string, string]
  strength: number
  fade: number
}

function readLook(): Look {
  const css = getComputedStyle(document.documentElement)
  const primary = parseHex(css.getPropertyValue('--primary')) ?? [255, 106, 26]
  const accent = parseHex(css.getPropertyValue('--backdrop-accent')) ?? parseHex(css.getPropertyValue('--accent')) ?? [255, 196, 107]
  const num = (name: string, fallback: number) => {
    const v = parseFloat(css.getPropertyValue(name))
    return Number.isFinite(v) ? v : fallback
  }
  return {
    dots: ramp(primary, accent, BUCKETS),
    tones: ramp(primary, accent, 2) as [string, string],
    strength: num('--backdrop-strength', 0.3),
    fade: num('--backdrop-fade', 0.6),
  }
}

function media(q: string): boolean {
  return typeof window.matchMedia === 'function' && window.matchMedia(q)?.matches === true
}

/**
 * Runs the backdrop on a canvas and returns a cleanup function. Draws at most
 * ~30 fps (24 on phones), stops while the tab is hidden, and draws one still
 * frame when the user prefers reduced motion.
 */
/** jsdom (tests) has no 2D canvas; skip the backdrop there entirely. */
function canDraw(): boolean {
  return typeof navigator !== 'undefined' && !/jsdom/i.test(navigator.userAgent) && typeof Path2D !== 'undefined'
}

export function startBackdrop(canvas: HTMLCanvasElement, hold = false): () => void {
  if (!canDraw()) return () => undefined
  let ctx: CanvasRenderingContext2D | null = null
  try {
    ctx = canvas.getContext('2d', { alpha: true })
  } catch {
    ctx = null
  }
  if (!ctx || typeof Path2D === 'undefined') return () => undefined
  const g = ctx
  const sparkle = new Path2D(SPARKLE_PATH)

  const still = hold || media('(prefers-reduced-motion: reduce)')
  let look = readLook()
  let w = 0
  let h = 0
  let small = false
  let stars: Twinkle[] = []
  let angles: number[] = []
  let raf = 0
  let last = 0
  let lastT = 0
  // Cursor: only a mouse or pen is tracked; touch gets tap ripples only.
  const tracks = !still && media('(hover: hover) and (pointer: fine)')
  const cursor = { x: -1e4, y: -1e4, on: false, amount: 0 }
  let ripples: Ripple[] = []

  const resize = () => {
    w = window.innerWidth
    h = window.innerHeight
    small = w < 720
    const dpr = Math.min(window.devicePixelRatio || 1, small ? 1 : 1.5)
    canvas.width = Math.round(w * dpr)
    canvas.height = Math.round(h * dpr)
    g.setTransform(dpr, 0, 0, dpr, 0, 0)
    stars = twinkles(w, h, small ? 7 : 16, Math.min(CONTENT_W, w), BAR)
    angles = stars.map(() => 0)
  }

  const draw = (t: number) => {
    const dt = lastT ? Math.min(0.1, Math.max(0, t - lastT)) : 0
    lastT = t
    g.clearRect(0, 0, w, h)
    // The cursor's pull fades in when it moves and out when it leaves.
    cursor.amount += ((cursor.on ? 1 : 0) - cursor.amount) * Math.min(1, dt * 5)
    if (cursor.amount < 0.002) cursor.amount = 0
    ripples = liveRipples(ripples, t)
    const shift = still ? 0 : Math.max(-h * 0.2, -window.scrollY * 0.08)
    const dots = ribbonField(w, h, t, {
      spacing: small ? 18 : 15,
      halfWidth: small ? 100 : Math.min(170, h * 0.22),
      maxR: small ? 3 : 3.8,
      buckets: BUCKETS,
      shift,
      pull: cursor.amount > 0 ? { x: cursor.x, y: cursor.y, amount: cursor.amount } : undefined,
    })

    // Dots near the cursor or under a ripple are lifted: bigger, and drawn
    // again brighter in a few steps. Everything else is one path per colour.
    const lifted: FieldDot[][] = Array.from({ length: HOT * BUCKETS }, () => [])
    const anyLift = cursor.amount > 0 || ripples.length > 0
    g.globalAlpha = look.strength
    for (let b = 0; b < BUCKETS; b++) {
      g.beginPath()
      for (const d of dots) {
        if (d.c !== b) continue
        if (anyLift) {
          const f = Math.min(1, pointerFalloff(Math.hypot(d.x - cursor.x, d.y - cursor.y), NEAR) * cursor.amount + rippleBoost(d.x, d.y, ripples, t))
          if (f > 0.04) {
            lifted[Math.min(HOT - 1, Math.floor(f * HOT)) * BUCKETS + b].push({ ...d, r: d.r * (1 + 0.85 * f) })
            continue
          }
        }
        g.moveTo(d.x + d.r, d.y)
        g.arc(d.x, d.y, d.r, 0, Math.PI * 2)
      }
      g.fillStyle = look.dots[b]
      g.fill()
    }
    if (anyLift) {
      for (let level = 0; level < HOT; level++) {
        g.globalAlpha = Math.min(0.95, look.strength * (1 + 1.7 * ((level + 1) / HOT)))
        for (let b = 0; b < BUCKETS; b++) {
          const list = lifted[level * BUCKETS + b]
          if (list.length === 0) continue
          g.beginPath()
          for (const d of list) {
            g.moveTo(d.x + d.r, d.y)
            g.arc(d.x, d.y, d.r, 0, Math.PI * 2)
          }
          g.fillStyle = look.dots[b]
          g.fill()
        }
      }
    }

    stars.forEach((s, i) => {
      // Sparkles near the cursor twinkle faster (their angle runs ahead, so no jumps).
      const near = cursor.amount > 0 ? pointerFalloff(Math.hypot(s.x - cursor.x, s.y - cursor.y), SPARK_NEAR) * cursor.amount : 0
      angles[i] = still ? 0 : (angles[i] ?? 0) + dt * s.speed * (1 + 3.5 * near)
      const a = still ? s.base * 0.7 : twinkleAt(s, angles[i]) * (1 + near * 0.6)
      g.globalAlpha = Math.min(1, look.strength * 2 * a)
      g.fillStyle = look.tones[s.tone]
      if (s.kind === 1) {
        g.beginPath()
        g.arc(s.x, s.y, s.size, 0, Math.PI * 2)
        g.fill()
      } else {
        const k = (s.size * (1 + near * 0.35)) / 24
        g.save()
        g.translate(s.x - (s.size * (1 + near * 0.35)) / 2, s.y - (s.size * (1 + near * 0.35)) / 2)
        g.scale(k, k)
        g.fill(sparkle)
        g.restore()
      }
    })

    // Knock the pattern back behind the content column so text keeps its contrast.
    const left = Math.max(0, (w - Math.min(CONTENT_W, w)) / 2 - 8)
    const full = left / w
    const soft = Math.max(0, left - 72) / w
    const knock = `rgba(0,0,0,${look.fade})`
    const grad = g.createLinearGradient(0, 0, w, 0)
    grad.addColorStop(0, full > 0 ? 'rgba(0,0,0,0)' : knock)
    if (full > 0) {
      grad.addColorStop(soft, 'rgba(0,0,0,0)')
      grad.addColorStop(full, knock)
      grad.addColorStop(1 - full, knock)
      grad.addColorStop(1 - soft, 'rgba(0,0,0,0)')
    }
    grad.addColorStop(1, full > 0 ? 'rgba(0,0,0,0)' : knock)
    g.globalAlpha = 1
    g.globalCompositeOperation = 'destination-out'
    g.fillStyle = grad
    g.fillRect(0, 0, w, h)
    g.globalCompositeOperation = 'source-over'
  }

  const frame = (now: number) => {
    raf = requestAnimationFrame(frame)
    const gap = small ? 1000 / 24 : 1000 / 30
    if (now - last < gap) return
    last = now
    draw(now / 1000)
  }

  const play = () => {
    if (still || raf || document.hidden) return
    raf = requestAnimationFrame(frame)
  }
  const pause = () => {
    cancelAnimationFrame(raf)
    raf = 0
  }

  const onResize = () => {
    resize()
    if (still || document.hidden) draw(0)
  }
  const onVisibility = () => (document.hidden ? pause() : play())

  const onMove = (e: PointerEvent) => {
    if (e.pointerType !== 'mouse' && e.pointerType !== 'pen') return
    cursor.x = e.clientX
    cursor.y = e.clientY
    cursor.on = true
  }
  const onOut = (e: MouseEvent) => {
    if (!e.relatedTarget) cursor.on = false
  }
  const onBlur = () => {
    cursor.on = false
  }
  const onDown = (e: PointerEvent) => {
    if (still || e.button !== 0 || !isEmptyBackground(e.target)) return
    ripples = [...liveRipples(ripples, performance.now() / 1000), { x: e.clientX, y: e.clientY, t0: performance.now() / 1000 }].slice(-4)
  }
  const themeWatch = new MutationObserver(() => {
    look = readLook()
    if (still) draw(0)
  })

  resize()
  draw(0)
  play()
  window.addEventListener('resize', onResize)
  document.addEventListener('visibilitychange', onVisibility)
  if (tracks) {
    window.addEventListener('pointermove', onMove, { passive: true })
    document.addEventListener('mouseout', onOut, { passive: true })
    window.addEventListener('blur', onBlur)
  }
  if (!still) window.addEventListener('pointerdown', onDown, { passive: true })
  themeWatch.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-palette'] })

  return () => {
    pause()
    window.removeEventListener('resize', onResize)
    document.removeEventListener('visibilitychange', onVisibility)
    window.removeEventListener('pointermove', onMove)
    document.removeEventListener('mouseout', onOut)
    window.removeEventListener('blur', onBlur)
    window.removeEventListener('pointerdown', onDown)
    themeWatch.disconnect()
  }
}

/**
 * Halftone ribbon and sparkles behind every screen. Fixed and never takes
 * pointer events (the UI above stays clickable), but it watches the window:
 * dots near a mouse swell and brighten, the ribbon leans toward it, sparkles
 * near it twinkle faster, and a tap on empty background sends out a ripple.
 * Touch screens get the tap ripple only; reduced motion gets a still frame.
 */
/** `still` keeps the dots but stops the drawing, as in a call. */
export function Backdrop({ still = false }: { still?: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null)
  const [enabled] = useState(canDraw)
  useEffect(() => {
    const canvas = ref.current
    return canvas ? startBackdrop(canvas, still) : undefined
  }, [still])
  return enabled ? <canvas ref={ref} className="backdrop" aria-hidden="true" /> : null
}
