import { frameLoop, type FrameLoop } from '../hooks/frameLoop'
import { easyModeOn, motionReduced, onFxEnvChange } from '../hooks/fxEnv'

/**
 * Jugnu, the firefly that lives on top of the app. Screens say what is going on
 * (a "wish": a mood, something to point at, a place to sit), and this decides how
 * to fly there and what to do in between. With no wish it looks after itself:
 * glances, hops, visits headings, and dozes off when nobody is around.
 *
 * It never takes a tap (pointer-events: none), and it only lands where it doesn't
 * cover a control. Position is one transform on the host; poses are jugnu.css.
 */
export type JugnuMood = 'idle' | 'hello' | 'listening' | 'thinking' | 'talking' | 'happy' | 'pointing' | 'resting' | 'offline'

export interface JugnuWish {
  mood?: JugnuMood
  /** CSS selector to fly beside and point at. */
  target?: string
  /** CSS selector to sit on. With `data-jugnu-seat` on that element it sits inside it, at its size. */
  perch?: string
  /** Leave the page completely, e.g. during a call. Any one `away` wins over every other wish. */
  away?: boolean
}

/* ---- wishes: any component can make one, the newest wins ---- */

const wishes = new Map<symbol, JugnuWish>()
const listeners = new Set<() => void>()
const cueListeners = new Set<(mood: JugnuMood, ms: number) => void>()

export function setJugnuWish(key: symbol, wish: JugnuWish | null): void {
  if (wish) wishes.set(key, wish)
  else wishes.delete(key)
  listeners.forEach((l) => l())
}

export function currentWish(): JugnuWish {
  const all = [...wishes.values()]
  return all.find((w) => w.away) ?? all[all.length - 1] ?? {}
}

/** A short reaction on top of whatever it is doing: `jugnuCue('happy')` after a letter is sent. */
export function jugnuCue(mood: JugnuMood, ms = 2080): void {
  cueListeners.forEach((l) => l(mood, ms))
}

export interface JugnuOpenOptions {
  /**
   * What a tap or a key does while Jugnu is still on the way. 'cancel' (the default): the page
   * doesn't open, the person's own tap decides. 'finish': the page opens at once, then their tap
   * goes ahead (the tour, where the next step counts on the page being there).
   */
  onTap?: 'cancel' | 'finish'
  /** Nobody asked for it: nothing happens at all unless he is free and the flight can be seen. */
  idle?: boolean
}

type Opener = (target: string, open: () => void, options: JugnuOpenOptions) => boolean
let opener: Opener | null = null

/**
 * Flies to a menu item, presses it, and opens the page with `open`, all within about a third of a
 * second. An item folded away in a menu is unfolded first, through the button that `aria-controls`
 * it. Only for something the person asked for. Whenever the flight can't be shown (no Jugnu, reduced
 * motion, easy mode, no such item) it just calls `open` straight away. The newest call wins.
 * Returns whether he set off.
 */
export function jugnuOpen(target: string, open: () => void, options: JugnuOpenOptions = {}): boolean {
  if (opener) return opener(target, open, options)
  if (!options.idle) open()
  return false
}

/* ---- the engine ---- */

interface Box {
  left: number
  top: number
  right: number
  bottom: number
}
interface Point {
  x: number
  y: number
}

const EDGE = 8
const HOME = '.assistant-open'
/** Never landed on, and never covered. */
const CONTROLS = 'button, a, input, textarea, select, label, [role="button"], [data-jugnu-avoid]'
/** Kept clear while pointing at something. */
const CARDS = '.tour-card, .incoming, [data-jugnu-avoid]'
/** Things worth a visit when it is bored. */
const SIGHTS = '[data-jugnu-spot], main h1, main h2'
const DOZE_AFTER = 45_000
/** The pressing hand's tip in the drawing (240 units wide), right arm raised at PRESS_AIM. */
const HAND = { x: 217, y: 114 }
const PRESS_AIM = 118
/** Contact comes this long after the dash ends, and the page opens then. */
const PRESS_MS = 180
/** After it opens a folded menu, it waits this long so the person sees the items. */
const MENU_MS = 350
/** The way from the menu button to the item. */
const ITEM_MS = 850
/** However the frames go, the page is open this long after it should have been. */
const LATE_MS = 500

const overlap = (a: Box, b: Box) =>
  Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) * Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top))
const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(n, hi))

function visible(selector: string | undefined): HTMLElement | null {
  if (!selector) return null
  for (const el of document.querySelectorAll<HTMLElement>(selector)) if (el.getClientRects().length > 0) return el
  return null
}

export interface JugnuEngine {
  /** The page changed: leave this one, arrive on the next. */
  goTo(screen: string): void
  destroy(): void
}

export function createJugnu(host: HTMLElement, screen: string, loop: FrameLoop = frameLoop()): JugnuEngine {
  const svg = host.querySelector<SVGElement>('.jg')!
  let size = 0
  let pos: Point = { x: 0, y: 0 }
  let vel: Point = { x: 0, y: 0 }
  let scale = 1
  let goalScale = 1
  /** Places still to pass, the last one is where it stops. */
  let path: Point[] = []
  let haste = 1
  /** It is dancing, jumping or pondering for its own fun. */
  let playing = false
  let onArrive: (() => void) | null = null
  let wish = currentWish()
  let cue: JugnuMood | null = null
  let state: 'home' | 'visiting' | 'travelling' | 'pressing' | 'gone' = 'gone'
  let trail = [screen]
  let side: 'left' | 'right' = 'right'
  let spotIndex = -1
  let followUntil = 0
  /** Small acts since the last flight, so it never just hovers for long. */
  let quiet = 0
  let lastActive = performance.now()
  let dozing = false
  let offline = navigator.onLine === false
  let still = motionReduced()
  let dead = false
  /** Goes up with every departure, so an interrupted one can't finish later. */
  let trip = 0
  interface Press {
    target: string
    open: () => void
    onTap: 'cancel' | 'finish'
    start: number
    lasts: number
    from: Point
    speed: Point
    fromScale: number
    /** Still on the way to the menu button, not the target. */
    toMenu: boolean
    /** The menu button that had to be pressed to show the target. */
    menu: HTMLElement | null
    spot: Point
    down: boolean
  }
  let press: Press | null = null
  /** A page change until then is the one it just opened. */
  let ownUntil = 0
  const timers = new Map<string, number>()

  const later = (name: string, ms: number, run: () => void) => {
    window.clearTimeout(timers.get(name))
    timers.set(name, window.setTimeout(() => {
      timers.delete(name)
      if (!dead) run()
    }, ms))
  }
  const cancel = (...names: string[]) =>
    names.forEach((n) => {
      window.clearTimeout(timers.get(n))
      timers.delete(n)
    })

  const boxAt = (p: Point, s = 1): Box => {
    const pad = (size * (1 - s)) / 2
    return { left: p.x + pad, top: p.y + pad, right: p.x + size - pad, bottom: p.y + size - pad }
  }
  const width = () => document.documentElement.clientWidth
  const height = () => window.innerHeight - (document.querySelector<HTMLElement>('[data-phone-nav]')?.offsetHeight ?? 0)
  const inside = (p: Point): Point => ({ x: clamp(p.x, EDGE, width() - size - EDGE), y: clamp(p.y, EDGE, height() - size - EDGE) })

  /** True when no control is underneath. The outer 12% of the box is empty, so it may brush past. */
  const clear = (p: Point): boolean => {
    const box = boxAt(p, 0.76)
    for (const el of document.querySelectorAll<HTMLElement>(CONTROLS)) {
      const r = el.getBoundingClientRect()
      if (r.width > 0 && r.height > 0 && overlap(box, r) > 0) return false
    }
    return true
  }

  /* -- looks -- */

  const look = (x: number, y: number) => {
    svg.style.setProperty('--lx', `${x.toFixed(1)}px`)
    svg.style.setProperty('--ly', `${y.toFixed(1)}px`)
  }
  const lookAt = (x: number, y: number) => {
    const dx = x - (pos.x + size / 2)
    const dy = y - (pos.y + size * 0.38)
    const d = Math.hypot(dx, dy) || 1
    look((dx / d) * 8, (dy / d) * 6)
  }
  const mood = (): JugnuMood => {
    if (press || state === 'pressing') return 'pointing'
    if (offline) return 'offline'
    if (cue) return cue
    if (wish.target && visible(wish.target)) return wish.mood ?? 'pointing'
    if (wish.mood) return wish.mood
    return dozing ? 'resting' : 'idle'
  }
  const dress = () => {
    const m = mood()
    if (svg.dataset.mood !== m) svg.dataset.mood = m
  }

  /* -- where to be -- */

  /** Beside the target: the free side with the least in the way. Keeps its side unless another is clearly better. */
  const beside = (t: DOMRect): Point => {
    const cards = [...document.querySelectorAll(CARDS)].map((c) => c.getBoundingClientRect()).filter((r) => r.width > 0)
    const mid = t.top + t.height / 2 - size / 2
    const gap = 6
    const spots: Point[] = [
      { x: t.right + gap, y: mid },
      { x: t.left - size - gap, y: mid },
      { x: t.right - size, y: t.top - size - gap },
      { x: t.left, y: t.top - size - gap },
      { x: t.right - size, y: t.bottom + gap },
      { x: t.left, y: t.bottom + gap },
      ...cards.flatMap((c) => [
        { x: c.right - size, y: c.bottom + gap },
        { x: c.right - size, y: c.top - size - gap },
        { x: c.right + gap, y: c.top },
        { x: c.left - size - gap, y: c.top },
      ]),
    ].map(inside)
    const cost = (p: Point) => {
      const b = boxAt(p, 0.6)
      const x = p.x + size / 2
      const y = p.y + size / 2
      const reach = Math.hypot(x - clamp(x, t.left, t.right), y - clamp(y, t.top, t.bottom))
      const far = reach * 3 + Math.hypot(x - (t.left + t.width / 2), y - (t.top + t.height / 2)) * 0.2
      return cards.reduce((sum, c) => sum + overlap(b, c) * 6, 0) + overlap(b, t) * 2 + far * 2
    }
    let best = 0
    spots.forEach((p, i) => {
      if (cost(p) < cost(spots[best])) best = i
    })
    if (spotIndex < 0 || spotIndex >= spots.length || cost(spots[best]) < cost(spots[spotIndex]) - 200) spotIndex = best
    return spots[spotIndex]
  }

  /** Its own place: on the Ask Saath button, or the nearest corner that is free. */
  const home = (): { p: Point; s: number } => {
    const seat = visible(wish.perch)
    if (seat?.hasAttribute('data-jugnu-seat')) {
      const r = seat.getBoundingClientRect()
      return { p: { x: r.left + r.width / 2 - size / 2, y: r.top + r.height / 2 - size / 2 }, s: Math.min(r.width, r.height) / size }
    }
    const on = seat ?? visible(HOME)
    const right = width() - size - EDGE
    const bottom = height() - size - EDGE
    const spots: Point[] = []
    if (on) {
      const r = on.getBoundingClientRect()
      spots.push({ x: r.right - size, y: r.top - size * 0.94 }, { x: r.left, y: r.top - size * 0.94 }, { x: r.left - size, y: r.bottom - size })
    }
    spots.push({ x: right, y: bottom }, { x: right, y: height() * 0.6 }, { x: right, y: height() * 0.35 }, { x: EDGE, y: bottom }, { x: EDGE, y: height() * 0.5 })
    const free = spots.map(inside).find(clear)
    // Nowhere is free: wait at the side, mostly off the page and small.
    return free ? { p: free, s: 1 } : { p: { x: width() - size * 0.42, y: height() * 0.45 }, s: 0.7 }
  }

  /* -- flying -- */

  const paint = () => {
    const lean = still ? 0 : clamp(vel.x * 0.022, -24, 24)
    host.style.transform = `translate3d(${pos.x.toFixed(1)}px, ${pos.y.toFixed(1)}px, 0) rotate(${lean.toFixed(1)}deg) scale(${scale.toFixed(3)})`
  }

  const fly = (to: Point, opts: { s?: number; haste?: number; curve?: boolean; then?: () => void } = {}) => {
    goalScale = opts.s ?? 1
    haste = opts.haste ?? 1
    onArrive = opts.then ?? null
    if (still) {
      pos = { ...to }
      vel = { x: 0, y: 0 }
      scale = goalScale
      path = []
      paint()
      const done = onArrive
      onArrive = null
      done?.()
      return
    }
    const dx = to.x - pos.x
    const dy = to.y - pos.y
    const far = Math.hypot(dx, dy)
    path = [to]
    // A long trip bends upwards, like something with wings.
    if (opts.curve !== false && far > size * 2) path.unshift({ x: pos.x + dx * 0.5, y: Math.max(EDGE - size * 0.3, pos.y + dy * 0.5 - Math.min(80, far * 0.22)) })
    loop.add(step)
  }

  const step = (dt: number, now: number): boolean => {
    if (dead) return false
    if (press) return dash(now)
    if (state === 'pressing') return false
    const target = state === 'home' && !cue && !offline ? visible(wish.target) : null
    if (target) {
      dress()
      const r = target.getBoundingClientRect()
      const p = beside(r)
      if (path.length < 2) path = [p]
      else path[path.length - 1] = p
      goalScale = 1
      point(r, p)
    } else if (state === 'home' && (now < followUntil || wish.perch)) {
      // The place it sits on may still be sliding in.
      const h = home()
      if (path.length < 2) path = [h.p]
      else path[path.length - 1] = h.p
      goalScale = h.s
    }

    if (still && path.length > 0) {
      pos = { ...path[path.length - 1] }
      scale = goalScale
      path = []
      paint()
    }
    if (path.length > 0) {
      const g = path[0]
      const k = 72 * haste
      const c = 14.4 * Math.sqrt(haste)
      let ax = (g.x - pos.x) * k - vel.x * c
      let ay = (g.y - pos.y) * k - vel.y * c
      // Eases into speed; braking is never limited, so it still stops where it should.
      const pull = Math.hypot(ax, ay)
      const most = 11000 * haste
      if (pull > most && ax * vel.x + ay * vel.y >= 0) {
        ax *= most / pull
        ay *= most / pull
      }
      vel.x += ax * dt
      vel.y += ay * dt
      const v = Math.hypot(vel.x, vel.y)
      const top = 2000 * haste
      if (v > top) {
        vel.x *= top / v
        vel.y *= top / v
      }
      pos.x += vel.x * dt
      pos.y += vel.y * dt
      scale += (goalScale - scale) * Math.min(1, dt * 9)
      const left = Math.hypot(g.x - pos.x, g.y - pos.y)
      if (path.length > 1 && left < size * 1.1) path.shift()
      else if (path.length === 1 && left < 0.6 && v < 8 && Math.abs(goalScale - scale) < 0.01) {
        pos = { ...g }
        vel = { x: 0, y: 0 }
        scale = goalScale
        path = []
        if (state === 'home' && !target && !timers.has('look')) look(0, 0)
      }
      const flying = v > 90
      if (flying !== svg.hasAttribute('data-flying')) svg.toggleAttribute('data-flying', flying)
      if (flying && !target) look(clamp(vel.x * 0.02, -8, 8), clamp(vel.y * 0.015, -6, 6))
      paint()
      if (onArrive && path.length <= 1 && left < 14) {
        const done = onArrive
        onArrive = null
        done()
      }
    }
    // A wish keeps the loop up: its target may still be loading, and its seat can move.
    const waiting = state === 'home' && !cue && !!(wish.target || visible(wish.perch))
    if (path.length === 0 && !target && now >= followUntil && !waiting) {
      svg.removeAttribute('data-flying')
      return false
    }
    return true
  }

  /* -- going to a menu item and pressing it -- */

  /** Where to hang so that the raised hand is on the lower part of the item. */
  const reach = (r: DOMRect): Point => {
    const px = size / 240
    const x = r.left + r.width / 2
    // A button is pressed near its lower edge, so its name stays readable; a picture in its middle.
    const y = r.height > 110 ? r.top + r.height / 2 : r.bottom - Math.min(8, r.height * 0.25)
    const left = x - HAND.x * px
    side = left >= 4 ? 'right' : 'left'
    return { x: side === 'right' ? left : x - (240 - HAND.x) * px, y: y - HAND.y * px }
  }

  const openFrom: Opener = (target, open, options) => {
    if (options.idle && !free()) return false
    // The one before is replaced, its page is no longer wanted.
    if (press) dropPress()
    const el = document.querySelector<HTMLElement>(target)
    let menu: HTMLElement | null = null
    let on = visible(target)
    if (el && !on) {
      // Folded away: find the visible button that opens the part it is in.
      for (const b of document.querySelectorAll<HTMLElement>('[aria-controls][aria-expanded="false"]')) {
        const part = document.getElementById(b.getAttribute('aria-controls') ?? '')
        if (part?.contains(el) && b.getClientRects().length > 0) menu = b
      }
      on = menu
    }
    if (!on || still || offline || document.hidden || state === 'gone' || hiddenByChoice() || el?.getAttribute('aria-current') === 'page') {
      if (!options.idle) open()
      if (state === 'pressing') release() // it was on its way somewhere else
      return false
    }

    wake()
    trip++
    cancel('visit', 'act', 'look', 'layout', 'live', 'after')
    onArrive = null
    path = []
    state = 'pressing'
    const spot = reach(on.getBoundingClientRect())
    const far = Math.hypot(spot.x - pos.x, spot.y - pos.y)
    const lasts = clamp(650 + far * 0.7, 850, 1400)
    press = {
      target,
      open,
      onTap: options.onTap ?? 'cancel',
      start: performance.now(),
      lasts,
      from: { ...pos },
      speed: { ...vel },
      fromScale: scale,
      toMenu: menu !== null,
      menu,
      spot,
      down: false,
    }
    svg.dataset.act = 'reach'
    dress()
    later('press', lasts + PRESS_MS + (menu ? MENU_MS + ITEM_MS + PRESS_MS : 0) + LATE_MS, finishPress)
    loop.add(step)
    return true
  }

  /** One frame of the dash: a curve that starts at its present speed and ends standing still. */
  const dash = (now: number): boolean => {
    const p = press!
    if (now < p.start) return true // about to leave, or letting the menu be seen
    const r = (p.toMenu ? p.menu : (visible(p.target) ?? p.menu))?.getBoundingClientRect()
    if (r) p.spot = reach(r)
    const t = clamp((now - p.start) / p.lasts, 0, 1)
    const t2 = t * t
    const t3 = t2 * t
    const s = (p.lasts / 1000) * (t3 - 2 * t2 + t)
    const e = 3 * t2 - 2 * t3
    const x = p.from.x + (p.spot.x - p.from.x) * e + p.speed.x * s
    const y = p.from.y + (p.spot.y - p.from.y) * e + p.speed.y * s
    svg.dataset.side = side
    svg.style.setProperty('--aim', `${side === 'right' ? -PRESS_AIM : PRESS_AIM}deg`)
    look(side === 'right' ? 7 : -7, -5)
    svg.toggleAttribute('data-flying', t < 0.8)
    vel = { x: (p.spot.x - p.from.x) * ((6 * t - 6 * t2) / (p.lasts / 1000)), y: 0 }
    pos = { x, y }
    scale = p.fromScale + (1 - p.fromScale) * e
    paint()
    if (t === 1 && !p.down) {
      p.down = true
      vel = { x: 0, y: 0 }
      svg.dataset.act = 'press'
      paint()
    }
    if (now - p.start >= p.lasts + PRESS_MS) {
      if (p.toMenu && p.menu) {
        ripple(p.menu.getBoundingClientRect())
        if (p.menu.getAttribute('aria-expanded') !== 'true') p.menu.click()
        Object.assign(p, { toMenu: false, start: now + MENU_MS, lasts: ITEM_MS, from: { ...pos }, speed: { x: 0, y: 0 }, fromScale: scale, down: false })
        svg.dataset.act = 'reach'
        return true
      }
      finishPress()
      return state !== 'pressing'
    }
    return true
  }

  const ripple = (r: DOMRect) => {
    const dot = document.createElement('i')
    dot.className = 'jugnu-ripple'
    dot.setAttribute('aria-hidden', 'true')
    dot.style.left = `${(r.left + r.width / 2).toFixed(1)}px`
    dot.style.top = `${(r.top + r.height / 2).toFixed(1)}px`
    document.body.append(dot)
    window.setTimeout(() => dot.remove(), 420)
  }

  /** Contact: the page opens now. */
  const finishPress = () => {
    const p = press
    if (!p) return
    const r = visible(p.target)?.getBoundingClientRect()
    if (r) ripple(r)
    dropPress()
    ownUntil = performance.now() + 1000
    // Nothing changed after all (it was already open): carry on from here.
    later('after', 700, () => {
      if (state === 'pressing') release()
    })
    p.open()
    if (p.menu?.isConnected && p.menu.getAttribute('aria-expanded') === 'true') p.menu.click()
  }

  const dropPress = () => {
    press = null
    cancel('press')
    vel = { x: 0, y: 0 }
    svg.removeAttribute('data-flying')
  }

  const release = () => {
    cancel('after', 'act')
    delete svg.dataset.act
    look(0, 0)
    state = 'home'
    settle()
  }

  /** The person did something while it was on the way. Runs before the page hears of it. */
  const onTap = (e: Event) => {
    if (!press) return
    if (e instanceof KeyboardEvent && e.key.length === 1 && e.key !== ' ') return // typing
    if (press.onTap === 'finish') return finishPress()
    dropPress()
    release()
  }

  /** Turns the arm and the eyes to the target. */
  const point = (r: DOMRect, from: Point) => {
    // The nearest part of the target, a little way in, reads better than its centre.
    const cx = from.x + size / 2
    const cy = from.y + size * 0.62
    const tx = clamp(cx, r.left + Math.min(40, r.width / 2), r.right - Math.min(40, r.width / 2))
    const ty = clamp(cy, r.top + Math.min(16, r.height / 2), r.bottom - Math.min(16, r.height / 2))
    const dx = tx - cx
    const dy = ty - cy
    if (Math.abs(dx) > 14) side = dx < 0 ? 'left' : 'right'
    let aim = (Math.atan2(-dx, dy) * 180) / Math.PI
    // Each arm stays on its own side of the body.
    aim = side === 'right' ? clamp(aim > 0 ? (aim > 90 ? -180 : 0) : aim, -150, -12) : clamp(aim < 0 ? (aim < -90 ? 180 : 0) : aim, 12, 150)
    svg.dataset.side = side
    svg.style.setProperty('--aim', `${aim.toFixed(0)}deg`)
    const d = Math.hypot(dx, dy) || 1
    look((dx / d) * 8, (dy / d) * 6)
  }

  /** Goes where the wish says, or home. */
  const settle = () => {
    if (state === 'gone' || state === 'travelling' || state === 'pressing') return
    state = 'home'
    cancel('visit')
    dress()
    const target = !cue && !offline ? visible(wish.target) : null
    if (target) {
      spotIndex = -1
      fly(beside(target.getBoundingClientRect()))
      if (still) point(target.getBoundingClientRect(), pos)
      loop.add(step)
      return
    }
    followUntil = performance.now() + 900
    const h = home()
    fly(h.p, { s: h.s })
    loop.add(step)
    live()
  }

  /* -- a life of its own -- */

  const free = () => state === 'home' && !wish.mood && !wish.target && !wish.perch && !cue && !offline && !document.hidden

  const live = () => later('live', 3200 + Math.random() * 4200, act)

  const act = () => {
    if (!free()) return live()
    if (!dozing && performance.now() - lastActive > DOZE_AFTER) {
      dozing = true
      look(0, 0)
      dress()
    }
    if (dozing) return live()
    const typing = document.activeElement?.matches('input, textarea, select') === true
    const dice = quiet > 2 ? 1 : Math.random()
    quiet++
    if (still || typing || visible('[role="dialog"]') || dice < 0.25) glance()
    else if (dice < 0.33) stunt('hop')
    else if (dice < 0.4) stunt('turn')
    else if (dice < 0.52) stunt('jump', 1300, 'happy')
    else if (dice < 0.65) stunt('dance', 3200, 'happy')
    else if (dice < 0.77) stunt('ponder', 3400, 'thinking')
    else if (!(Math.random() < 0.5 ? visit() || wander() : wander() || visit())) glance()
    live()
  }

  const glance = () => {
    look(Math.random() * 16 - 8, Math.random() * 9 - 4)
    later('look', 900 + Math.random() * 900, () => look(0, 0))
  }

  /** Playing on its own, with a face to match. Anything the person starts ends it. */
  const stunt = (name: 'hop' | 'turn' | 'jump' | 'dance' | 'ponder', ms = 750, face: JugnuMood | null = null) => {
    playing = true
    cue = face
    dress()
    svg.dataset.act = name
    later('act', ms, () => {
      delete svg.dataset.act
      if (!playing) return
      playing = false
      cue = null
      dress()
    })
  }

  /** A slow stroll to an empty place not far away, and back. */
  const wander = (): boolean => {
    for (let i = 0; i < 12; i++) {
      const turn = Math.random() * Math.PI * 2
      const far = 110 + Math.random() * 200
      const p = inside({ x: pos.x + Math.cos(turn) * far, y: pos.y + Math.sin(turn) * far })
      if (Math.hypot(p.x - pos.x, p.y - pos.y) < 80 || !clear(p)) continue
      state = 'visiting'
      quiet = 0
      fly(p, { haste: 0.3, then: () => later('visit', 1400, settle) })
      return true
    }
    return false
  }

  /** Flies to something on the page, has a look, and comes back. */
  const visit = (): boolean => {
    const sights = [...document.querySelectorAll<HTMLElement>(SIGHTS)]
      .map((el) => el.getBoundingClientRect())
      .filter((r) => r.width > 0 && r.top > 60 && r.bottom < height() - 40)
    while (sights.length > 0) {
      const r = sights.splice(Math.floor(Math.random() * sights.length), 1)[0]
      const p = [
        { x: r.right - size, y: r.top - size * 0.9 },
        { x: width() - size - EDGE, y: r.top + r.height / 2 - size / 2 },
      ]
        .map(inside)
        .find(clear)
      if (!p) continue
      state = 'visiting'
      quiet = 0
      fly(p, {
        haste: 0.4,
        then: () => {
          lookAt(r.left + r.width * 0.4, r.top + r.height / 2)
          later('visit', 2200, settle)
        },
      })
      return true
    }
    return false
  }

  /* -- coming, going, changing page -- */

  const show = (on: boolean) => {
    host.style.visibility = on ? 'visible' : 'hidden'
  }

  const enter = (from: 1 | -1, then: () => void) => {
    state = 'travelling'
    show(true)
    scale = 1
    pos = { x: from > 0 ? width() + size * 0.4 : -size * 1.4, y: height() * 0.3 }
    vel = { x: 0, y: 0 }
    then()
  }

  /** First thing on a new page: stop by its heading, look at it, then settle. */
  const arrive = (from: 1 | -1) =>
    enter(from, () => {
      seePage()
    })

  /** Stops by the new page's heading, then goes to its place. */
  const seePage = () => {
    const go = () => {
      state = 'home'
      settle()
    }
    const head = visible('main h1') ?? visible('main h2')
    const r = head?.getBoundingClientRect()
    const p = r && [{ x: r.right - size, y: r.top - size * 0.9 }, { x: width() - size - EDGE, y: r.top + r.height / 2 - size / 2 }, { x: width() - size - EDGE, y: r.bottom + 8 }].map(inside).find(clear)
    if (still || !r || !p || wish.target || wish.perch || offline) return go()
    state = 'travelling'
    fly(p, {
      then: () => {
        lookAt(r.left + r.width * 0.3, r.top + r.height / 2)
        later('visit', 650, go)
      },
    })
  }

  const leave = (to: 1 | -1, then: () => void) => {
    state = 'travelling'
    cancel('visit', 'act', 'after')
    delete svg.dataset.act
    const mine = ++trip
    const outside = () => pos.x > width() || pos.x < -size
    if (still || outside()) return then()
    fly({ x: to > 0 ? width() + size * 0.6 : -size * 1.6, y: pos.y - size * 0.5 }, { haste: 1.6, curve: false })
    // Past the edge counts as gone; the spring would take a while to come to rest out there.
    const watch = () => {
      if (dead || mine !== trip) return false
      if (!outside()) return true
      path = []
      then()
      return false
    }
    loop.add(watch)
  }

  const vanish = () => {
    if (state === 'gone') return
    leave(1, () => {
      state = 'gone'
      path = []
      show(false)
      if (!hiddenByChoice()) arrive(1) // called back on its way out
    })
  }

  const hiddenByChoice = () => wish.away === true || easyModeOn()

  /** Something changed: a wish, easy mode, the network. */
  const update = () => {
    wish = currentWish()
    if (playing && (wish.mood || wish.target || wish.perch)) {
      cancel('cue', 'act')
      cue = null
      playing = false
      delete svg.dataset.act
    }
    if (wish.mood || wish.target || wish.perch) wake()
    if (hiddenByChoice()) {
      cancel('cue', 'live', 'look')
      cue = null
      if (press) dropPress()
      return vanish()
    }
    if (state === 'gone') return arrive(1)
    if (state === 'travelling' || state === 'pressing') return dress()
    settle()
  }

  const goTo = (next: string) => {
    if (next === trail[trail.length - 1]) return
    // Going back to the page before looks like going back.
    const back = next === trail[trail.length - 2]
    const own = performance.now() < ownUntil && state === 'pressing' && !press
    ownUntil = 0
    // Someone else changed the page while it was on its way: that one stands.
    if (press) dropPress()
    trail = back ? trail.slice(0, -1) : [...trail, next].slice(-8)
    wake()
    cancel('cue')
    cue = null
    wish = currentWish()
    if (hiddenByChoice()) return vanish()
    dress()
    if (state === 'gone') return arrive(1)
    if (own) {
      // It opened this page itself, so it is already here: down from the menu to the page.
      cancel('after', 'act')
      delete svg.dataset.act
      return seePage()
    }
    const to = back ? -1 : 1
    leave(to, () => arrive(to > 0 ? -1 : 1))
  }

  /* -- what it notices -- */

  function wake() {
    lastActive = performance.now()
    if (!dozing) return
    dozing = false
    dress()
    if (!still) stunt('hop')
  }

  const onCue = (m: JugnuMood, ms: number) => {
    if (hiddenByChoice() || state === 'gone') return
    wake()
    playing = false
    cue = m
    dress()
    later('cue', ms, () => {
      cue = null
      if (state === 'home') settle()
      else dress()
    })
  }

  const onPointer = (e: PointerEvent) => {
    wake()
    if (state !== 'home' || wish.target || wish.perch || dozing) return
    lookAt(e.clientX, e.clientY)
    later('look', 1200, () => look(0, 0))
  }
  const onMove = (e: PointerEvent) => {
    if (e.pointerType !== 'mouse') return
    lastActive = performance.now()
    if (dozing) wake()
    // A mouse coming close: step aside, so the page behind it can be read.
    if (!free() || still || path.length > 0) return
    const near = Math.hypot(e.clientX - pos.x - size / 2, e.clientY - pos.y - size / 2) < size * 0.55
    if (near) {
      const p = inside({ x: pos.x + (e.clientX > pos.x + size / 2 ? -1 : 1) * size * 1.3, y: pos.y - size * 0.5 })
      if (!clear(p)) return
      state = 'visiting'
      fly(p, { curve: false, haste: 1.5, then: () => later('visit', 1800, settle) })
    }
  }
  const onLayout = () => {
    size = host.offsetWidth || 80
    wake()
    // Visits are to a place on the page, so a scroll ends them.
    if (state === 'home' || state === 'visiting') later('layout', 140, settle)
  }
  const onPhoneNavChange = () => {
    if (state === 'home' || state === 'visiting') later('layout', 0, settle)
  }
  const onScroll = () => {
    lastActive = performance.now()
    if ((state === 'home' && !wish.target) || state === 'visiting') later('layout', 180, settle)
  }
  const onNet = () => {
    const was = offline
    offline = navigator.onLine === false
    if (press) finishPress()
    if (was && !offline) onCue('happy', 2080)
    if (state === 'home' || state === 'visiting') settle()
  }
  const onHidden = () => {
    svg.toggleAttribute('data-paused', document.hidden)
    if (document.hidden) {
      if (press) finishPress()
      cancel('live')
    }
    else {
      wake() // time away isn't boredom
      if (state === 'home') settle()
    }
  }
  const onEnv = () => {
    still = motionReduced()
    update()
  }

  size = host.offsetWidth || 80
  listeners.add(update)
  cueListeners.add(onCue)
  const offEnv = onFxEnvChange(onEnv)
  opener = openFrom
  window.addEventListener('pointerdown', onTap, { passive: true, capture: true })
  window.addEventListener('keydown', onTap, { passive: true, capture: true })
  window.addEventListener('pointerdown', onPointer, { passive: true })
  window.addEventListener('pointermove', onMove, { passive: true })
  window.addEventListener('keydown', wake, { passive: true })
  window.addEventListener('scroll', onScroll, { passive: true, capture: true })
  window.addEventListener('resize', onLayout)
  window.addEventListener('phone-nav-change', onPhoneNavChange)
  window.addEventListener('online', onNet)
  window.addEventListener('offline', onNet)
  document.addEventListener('visibilitychange', onHidden)

  show(false)
  if (!hiddenByChoice()) {
    arrive(1)
    if (!wish.mood && !wish.target) onCue('hello', 2680)
  }

  return {
    goTo,
    destroy() {
      dead = true
      if (opener === openFrom) opener = null
      press = null
      window.removeEventListener('pointerdown', onTap, { capture: true })
      window.removeEventListener('keydown', onTap, { capture: true })
      loop.remove(step)
      timers.forEach((id) => window.clearTimeout(id))
      listeners.delete(update)
      cueListeners.delete(onCue)
      offEnv()
      window.removeEventListener('pointerdown', onPointer)
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('keydown', wake)
      window.removeEventListener('scroll', onScroll, { capture: true })
      window.removeEventListener('resize', onLayout)
      window.removeEventListener('phone-nav-change', onPhoneNavChange)
      window.removeEventListener('online', onNet)
      window.removeEventListener('offline', onNet)
      document.removeEventListener('visibilitychange', onHidden)
    },
  }
}
