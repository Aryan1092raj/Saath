import { lazy, useRef, useState, type ReactNode } from 'react'
import { useOnScreen, useReducedMotion } from '../three/support'
import { BRIDGE_ORBIT } from '../three/interaction'
import { useOrbitControl } from '../hooks/useOrbitControl'
import { Scene3D } from './Scene3D'
import { ribbonDots } from './Decor'

const BridgeScene = lazy(() => import('../three/BridgeScene'))

export type BridgeSide = 'you' | 'them'

const RIBBON = ribbonDots({ from: [83, 92], ctrl: [160, 4], to: [237, 92], cols: 30, rows: 7, width: 15, maxR: 2.7 })

/** Where each dot sits along the ribbon, 0 at your end and 1 at theirs, for the fallback's wave. */
export function alongRibbon(x: number, from = 83, to = 237): number {
  return +Math.max(0, Math.min(1, (x - from) / (to - from))).toFixed(3)
}

/**
 * SVG stand-in: two orbs joined by a halftone dot ribbon, orange to amber. It
 * tilts with the same drag as the 3D scene (CSS variables on the stage), and a
 * tap sends a wave of dots from the tapped orb to the other.
 */
function FallbackBridge({ wave }: { wave: { side: BridgeSide; n: number } | null }) {
  const n = wave?.n ?? 0
  return (
    <div className="bridge-fallback" aria-hidden="true" data-wave={wave?.side}>
      <svg width="320" height="140" viewBox="0 0 320 140" preserveAspectRatio="xMidYMid meet">
        <defs>
          <linearGradient id="bridge-ribbon" gradientUnits="userSpaceOnUse" x1="83" y1="0" x2="237" y2="0">
            <stop offset="0" style={{ stopColor: 'var(--you)' }} />
            <stop offset="1" style={{ stopColor: 'var(--them)' }} />
          </linearGradient>
        </defs>
        {/* keyed on the wave so each tap restarts the CSS animation */}
        <g className="bridge-ribbon" fill="url(#bridge-ribbon)" key={n}>
          {RIBBON.map((d, i) => (
            <circle key={i} cx={d.x} cy={d.y} r={d.r} style={{ ['--t' as string]: alongRibbon(d.x) }} />
          ))}
        </g>
      </svg>
      <span className={`bridge-dot you${wave?.side === 'you' ? ' pulse' : ''}`} key={`y${n}`} />
      <span className={`bridge-dot them${wave?.side === 'them' ? ' pulse' : ''}`} key={`t${n}`} />
    </div>
  )
}

/**
 * Two languages as two orbs, joined by a halftone ribbon of dots.
 * Labels sit over each orb as plain HTML so screen readers and fonts behave.
 *
 * Interactive: drag (or arrow keys) to turn it, it leans toward the cursor,
 * dots near the cursor light up, and with `onPlay` each orb is a real button:
 * hover swells it, a click or Enter sends a wave across to the other orb.
 */
export function LanguageBridge({
  left,
  right,
  caption,
  actions,
  onPlay,
}: {
  left: ReactNode
  right: ReactNode
  caption?: ReactNode
  /** Accessible names for the two orb buttons. */
  actions?: Record<BridgeSide, string>
  /** Called when an orb is clicked or activated from the keyboard. */
  onPlay?: (side: BridgeSide) => void
}) {
  const reduced = useReducedMotion()
  const box = useRef<HTMLElement>(null)
  const stage = useRef<HTMLDivElement>(null)
  const active = useOnScreen(box)
  const [wave, setWave] = useState<{ side: BridgeSide; n: number } | null>(null)
  const { ctl, pulse, setHover } = useOrbitControl(stage, {
    options: BRIDGE_ORBIT,
    reduced,
    parallax: true,
    keyboard: true,
    cssVars: true,
  })
  const play = (side: BridgeSide) => {
    pulse(side)
    setWave((w) => ({ side, n: (w?.n ?? 0) + 1 }))
    onPlay?.(side)
  }
  const hit = (side: BridgeSide) => (
    <button
      type="button"
      className={`bridge-hit ${side}`}
      data-cursor="Play"
      aria-label={actions?.[side]}
      onPointerEnter={() => setHover(side)}
      onPointerLeave={() => setHover(null)}
      onFocus={() => setHover(side)}
      onBlur={() => setHover(null)}
      onClick={() => {
        // The click that ends a drag is not a tap on the orb.
        if (ctl.current.dragged) {
          ctl.current.dragged = false
          return
        }
        play(side)
      }}
    />
  )
  const interactive = !!onPlay
  return (
    <figure className="bridge" ref={box}>
      <div
        className="bridge-stage"
        data-cursor="Drag"
        ref={stage}
        role="group"
        aria-label="Language bridge. Drag or use the arrow keys to turn it."
        tabIndex={interactive ? undefined : 0}
      >
        <Scene3D
          fallback={<FallbackBridge wave={wave} />}
          render={(onLost, dpr) => (
            <BridgeScene reduced={reduced} active={active} dpr={dpr} onLost={onLost} control={ctl} stage={stage} />
          )}
        />
        <div className="bridge-label you">{left}</div>
        <div className="bridge-label them">{right}</div>
        {interactive && hit('you')}
        {interactive && hit('them')}
      </div>
      {caption && <figcaption>{caption}</figcaption>}
    </figure>
  )
}

const BAND = ribbonDots({ from: [8, 40], ctrl: [160, 10], to: [312, 40], cols: 52, rows: 5, width: 11, maxR: 2.5 })

/** SVG band for the fallback: dots up to `progress` lit, the rest dimmed. */
function FallbackBand({ progress }: { progress: number }) {
  return (
    <div className="band-fallback" aria-hidden="true">
      <svg width="320" height="56" viewBox="0 0 320 56" preserveAspectRatio="xMidYMid meet">
        <defs>
          <linearGradient id="band-ribbon" gradientUnits="userSpaceOnUse" x1="8" y1="0" x2="312" y2="0">
            <stop offset="0" style={{ stopColor: 'var(--you)' }} />
            <stop offset="1" style={{ stopColor: 'var(--them)' }} />
          </linearGradient>
        </defs>
        <g fill="url(#band-ribbon)">
          {BAND.map((d, i) => (
            <circle key={i} cx={d.x} cy={d.y} r={d.r} className={(d.x - 8) / 304 <= progress + 0.01 ? 'lit' : undefined} />
          ))}
        </g>
      </svg>
    </div>
  )
}

/**
 * A long, flat halftone ribbon for page headers (the guide). `progress` (0..1)
 * lights the ribbon from your end toward theirs. Decorative, but it still
 * answers the pointer: drag to tilt it, dots under the cursor light up and a
 * tap sends a wave along it.
 */
export function RibbonBand({ progress = 1, flat = false }: { progress?: number; flat?: boolean }) {
  const reduced = useReducedMotion()
  const box = useRef<HTMLDivElement>(null)
  const active = useOnScreen(box)
  const { ctl, pulse } = useOrbitControl(box, { options: BRIDGE_ORBIT, reduced, parallax: true, cssVars: true })
  const p = Math.max(0, Math.min(1, progress))
  return (
    <div
      className="ribbon-band"
      data-cursor="Drag"
      ref={box}
      aria-hidden="true"
      onClick={() => {
        if (ctl.current.dragged) ctl.current.dragged = false
        else pulse('band')
      }}
    >
      <Scene3D
        fallback={<FallbackBand progress={p} />}
        flat={flat}
        render={(onLost, dpr) => (
          <BridgeScene variant="band" progress={p} reduced={reduced} active={active} dpr={dpr} onLost={onLost} control={ctl} />
        )}
      />
    </div>
  )
}
