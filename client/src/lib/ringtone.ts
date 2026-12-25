/**
 * A soft ringtone made with WebAudio: two warm sine notes, a pause, again. No audio
 * files. Browsers keep audio muted until the page has had a tap or key press, so
 * `armRingtone` opens one shared context on the first one and every ring reuses it.
 */

type Ctx = AudioContext

function makeContext(): Ctx | null {
  if (typeof window === 'undefined') return null
  const Ctor = (window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext) as
    | typeof AudioContext
    | undefined
  if (typeof Ctor !== 'function') return null
  try {
    return new Ctor()
  } catch {
    return null
  }
}

let shared: Ctx | null = null

function resume(): void {
  shared ??= makeContext()
  if (shared && shared.state !== 'running') void shared.resume().catch(() => undefined)
}

/** Unlocks ring sound on any tap or key press, also after a phone paused it. Returns a cleanup. */
export function armRingtone(): () => void {
  // Safari on iPhone counts the end of a touch, not its start, as the tap.
  const events = ['pointerdown', 'touchend', 'keydown'] as const
  for (const e of events) window.addEventListener(e, resume, true)
  return () => {
    for (const e of events) window.removeEventListener(e, resume, true)
  }
}

/** One "ding-dong": two notes with soft attacks and long tails. */
function chime(ctx: Ctx, at: number, volume: number): void {
  const notes: [number, number][] = [
    [659.25, 0], // E5
    [523.25, 0.32], // C5
  ]
  for (const [freq, offset] of notes) {
    const osc = ctx.createOscillator()
    const gain = ctx.createGain()
    osc.type = 'sine'
    osc.frequency.value = freq
    const start = at + offset
    gain.gain.setValueAtTime(0.0001, start)
    gain.gain.exponentialRampToValueAtTime(volume, start + 0.04)
    gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.9)
    osc.connect(gain).connect(ctx.destination)
    osc.start(start)
    osc.stop(start + 1)
  }
}

export const RING_EVERY_MS = 2600

/** Starts ringing; returns a function that stops it. Safe to call where audio is missing. */
export function startRingtone(volume = 0.18): () => void {
  resume()
  const ctx = shared
  if (!ctx) return () => undefined
  // While audio is locked the clock stands still, so notes would pile up and play at once.
  const ring = () => {
    if (ctx.state === 'running') chime(ctx, ctx.currentTime + 0.05, volume)
  }
  ring()
  // Rings the moment a tap unlocks the sound.
  ctx.addEventListener('statechange', ring)
  const timer = window.setInterval(ring, RING_EVERY_MS)
  return () => {
    window.clearInterval(timer)
    ctx.removeEventListener('statechange', ring)
  }
}

/** A short buzz pattern on phones that support it. */
export function vibrate(): void {
  try {
    navigator.vibrate?.([300, 200, 300])
  } catch {
    /* not supported */
  }
}
