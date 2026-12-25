import { lazy, useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode, type RefObject } from 'react'
import { useOnScreen, useReducedMotion } from '../three/support'
import { constellationLayout, orbitPoint, project, threadDots } from '../three/constellation'
import { CONSTELLATION_SPIN } from '../three/interaction'
import { useOrbitControl, type OrbitControl } from '../hooks/useOrbitControl'
import { agoText } from '../lib/familyApi'
import { Scene3D } from './Scene3D'
import { initials } from './Avatar'

const ConstellationScene = lazy(() => import('../three/ConstellationScene'))

export interface ConstellationMember {
  id: string
  name: string
  /** Days since the last call, when known (null: never called). Shown in the hover tooltip. */
  daysSince?: number | null
  /** Open care notes about this person; above zero, a gentle amber ring pulses around them. */
  care?: number
}

const W = 320
const H = 200
const CX = W / 2
const CY = H / 2 + 6
const SCALE = 58

/** Tooltip line under the name: "Last call 3 days ago", "No calls yet", or nothing when unknown. */
export function lastCallLine(m: Pick<ConstellationMember, 'daysSince'>): string {
  if (m.daysSince === undefined) return ''
  if (m.daysSince === null) return 'No calls yet'
  const ago = agoText(m.daysSince)
  return ago ? `Last call ${ago}` : ''
}

/** Tooltip line for care notes: "2 care notes", or nothing. */
export function careLine(m: Pick<ConstellationMember, 'care'>): string {
  const n = m.care ?? 0
  return n > 0 ? `${n} care note${n === 1 ? '' : 's'}` : ''
}

/**
 * Next member to light with the arrow keys, wrapping around; -1 (nobody lit)
 * starts from the first or the last.
 */
export function stepHighlight(current: number, count: number, dir: 1 | -1): number {
  if (count <= 0) return -1
  if (current < 0 || current >= count) return dir === 1 ? 0 : count - 1
  return (current + dir + count) % count
}

/** Re-renders the SVG fallback while a drag spin is moving (the scene reads the same state itself). */
function useSpin(control: RefObject<OrbitControl>, enabled: boolean): number {
  const [spin, setSpin] = useState(0)
  useEffect(() => {
    const c = control.current
    if (!c || !enabled) return
    let raf = 0
    const set = () => {
      raf = 0
      setSpin(c.orbit.yaw)
    }
    const ask = () => {
      if (!raf && typeof requestAnimationFrame === 'function') raf = requestAnimationFrame(set)
      else if (typeof requestAnimationFrame !== 'function') set()
    }
    c.invalidate = ask
    return () => {
      if (c.invalidate === ask) c.invalidate = null
      if (raf) cancelAnimationFrame(raf)
    }
  }, [control, enabled])
  return spin
}

/** SVG stand-in: the same layout, frozen (drag still spins it), with the members' initials. */
function FallbackConstellation({
  members,
  highlight,
  control,
  onHover,
  onPick,
}: {
  members: ConstellationMember[]
  highlight: number
  control: RefObject<OrbitControl>
  onHover?: (i: number | null) => void
  onPick?: (i: number) => void
}) {
  const spin = useSpin(control, true)
  const { slots } = useMemo(() => constellationLayout(members.length), [members.length])
  const points = slots.map((s) => project(orbitPoint(s, 0, spin), SCALE, CX, CY))
  const centre = { x: CX, y: CY }
  const tip = highlight >= 0 ? points[highlight] : undefined
  const tipMember = highlight >= 0 ? members[highlight] : undefined
  return (
    <div className={`constellation-fallback${slots.length === 0 ? ' alone' : ''}`}>
      <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="xMidYMid meet" aria-hidden="true">
        <defs>
          <radialGradient id="cst-you" cx="35%" cy="30%">
            <stop offset="0" style={{ stopColor: 'var(--you-hi)' }} />
            <stop offset="0.65" style={{ stopColor: 'var(--you)' }} />
          </radialGradient>
          <radialGradient id="cst-them" cx="35%" cy="30%">
            <stop offset="0" style={{ stopColor: 'var(--them-hi)' }} />
            <stop offset="0.65" style={{ stopColor: 'var(--them)' }} />
          </radialGradient>
        </defs>
        {slots.length === 0 ? (
          <ellipse className="cst-ring" cx={CX} cy={CY} rx={SCALE * 1.3} ry={SCALE * 1.3 * Math.sin(0.42)} />
        ) : (
          points.map((p, i) => (
            <g key={i} className={`cst-thread${i === highlight ? ' hi' : ''}`} style={{ ['--i' as string]: i }}>
              {threadDots(centre, p, 9, 2.2).map((d, k) => (
                <circle key={k} cx={d.x} cy={d.y} r={d.r} />
              ))}
            </g>
          ))
        )}
        <circle className="cst-you" cx={CX} cy={CY} r={28} fill="url(#cst-you)" />
        {points.map((p, i) => (
          <g
            key={members[i].id}
            className={`cst-member${i === highlight ? ' hi' : ''}`}
            style={{ ['--i' as string]: i }}
            transform={`translate(${p.x} ${p.y})`}
            onPointerEnter={onHover ? () => onHover(i) : undefined}
            onPointerLeave={onHover ? () => onHover(null) : undefined}
            onClick={
              onPick
                ? () => {
                    if (control.current?.dragged) control.current.dragged = false
                    else onPick(i)
                  }
                : undefined
            }
          >
            {(members[i].care ?? 0) > 0 && <circle className="cst-care-ring" r={13 * p.depth + 4} />}
            <circle className="cst-orb" r={13 * p.depth} fill="url(#cst-them)" />
            <text dy="0.35em" textAnchor="middle">
              {initials(members[i].name)}
            </text>
          </g>
        ))}
      </svg>
      {tip && tipMember && <Tooltip member={tipMember} style={{ ['--tip-x' as string]: tip.x, ['--tip-y' as string]: tip.y }} />}
    </div>
  )
}

function Tooltip({ member, style }: { member: ConstellationMember; style?: CSSProperties }) {
  const line = lastCallLine(member)
  const care = careLine(member)
  return (
    <div className="cst-tip" style={style} aria-hidden="true">
      <strong>{member.name}</strong>
      {line && <span>{line}</span>}
      {care && <span className="cst-tip-care">{care}</span>}
    </div>
  )
}

/**
 * Home hero: you as an orb in the middle, family on orbits around you, joined
 * by halftone threads. Pointing at a member lights it up and tells the page
 * (so the matching card can light up too) and shows a tooltip with their name
 * and last call; tapping picks it. Drag sideways (or Left/Right) to spin the
 * orbits; Up/Down move between people and Enter opens their card. With nobody
 * yet, your orb breathes inside an empty orbit.
 */
export function FamilyConstellation({
  members,
  highlightId = null,
  onHighlight,
  onPick,
  children,
}: {
  members: ConstellationMember[]
  highlightId?: string | null
  onHighlight?: (id: string | null) => void
  onPick?: (id: string) => void
  /** Overlay, such as labels; sits above the scene. */
  children?: ReactNode
}) {
  const reduced = useReducedMotion()
  const box = useRef<HTMLDivElement>(null)
  const active = useOnScreen(box)
  const { slots, overflow } = constellationLayout(members.length)
  const drawn = members.slice(0, slots.length)
  const highlight = highlightId === null ? -1 : drawn.findIndex((m) => m.id === highlightId)
  const { ctl, pulse } = useOrbitControl(box, { options: CONSTELLATION_SPIN, reduced, axes: 'x', keyboard: true })
  const hover = onHighlight ? (i: number | null) => onHighlight(i === null ? null : (drawn[i]?.id ?? null)) : undefined
  const pick = onPick
    ? (i: number) => {
        if (!drawn[i]) return
        pulse(String(i))
        onPick(drawn[i].id)
      }
    : undefined

  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget || drawn.length === 0) return
    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && hover) {
      e.preventDefault()
      hover(stepHighlight(highlight, drawn.length, e.key === 'ArrowDown' ? 1 : -1))
    } else if ((e.key === 'Enter' || e.key === ' ') && pick && highlight >= 0) {
      e.preventDefault()
      pick(highlight)
    } else if (e.key === 'Escape' && hover) hover(null)
  }

  const interactive = drawn.length > 0
  const label =
    drawn.length === 0
      ? 'You, waiting for your first call.'
      : `You and ${drawn.length} ${drawn.length === 1 ? 'person' : 'people'} you call. Drag or use left and right arrows to spin, up and down to move between people, Enter to open their card.`

  return (
    <div
      className="constellation"
      data-cursor={drawn.length > 0 ? 'Drag' : undefined}
      ref={box}
      data-count={drawn.length}
      role="group"
      tabIndex={interactive ? 0 : undefined}
      aria-label={label}
      onKeyDown={onKey}
      onBlur={interactive && hover ? () => hover(null) : undefined}
    >
      <Scene3D
        fallback={<FallbackConstellation members={drawn} highlight={highlight} control={ctl} onHover={hover} onPick={pick} />}
        render={(onLost, dpr) => (
          <>
            <ConstellationScene
              count={drawn.length}
              care={drawn.map((m) => (m.care ?? 0) > 0)}
              highlight={highlight}
              reduced={reduced}
              active={active}
              dpr={dpr}
              onLost={onLost}
              onHover={hover}
              onPick={pick}
              control={ctl}
              stage={box}
            />
            {highlight >= 0 && drawn[highlight] && <Tooltip member={drawn[highlight]} />}
          </>
        )}
      />
      {overflow > 0 && <span className="constellation-more mono">+{overflow}</span>}
      {highlight >= 0 && drawn[highlight] && (
        <span className="sr-only" aria-live="polite">
          {drawn[highlight].name}
          {lastCallLine(drawn[highlight]) ? `, ${lastCallLine(drawn[highlight]).toLowerCase()}` : ''}
          {careLine(drawn[highlight]) ? `, ${careLine(drawn[highlight])}` : ''}
        </span>
      )}
      {children}
    </div>
  )
}
