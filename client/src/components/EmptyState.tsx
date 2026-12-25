import type { ReactNode } from 'react'

export type EmptyArt = 'family' | 'calls' | 'notes' | 'search'

/** Small Ember drawings for empty lists: orbs, dotted orbits and halftone dots. */
function Art({ kind }: { kind: EmptyArt }) {
  const dots = (cx: number, cy: number, r: number, n: number, from = 0, to = Math.PI * 2) =>
    Array.from({ length: n }, (_, i) => {
      const a = from + ((to - from) * i) / Math.max(1, n - 1)
      return <circle key={i} cx={+(cx + Math.cos(a) * r).toFixed(1)} cy={+(cy + Math.sin(a) * r * 0.42).toFixed(1)} r={1.6} />
    })
  return (
    <svg className={`empty-art empty-art-${kind}`} width="120" height="80" viewBox="0 0 120 80" aria-hidden="true" focusable="false">
      {kind === 'family' && (
        <>
          <g className="ea-dots">{dots(60, 44, 46, 26)}</g>
          <circle className="ea-you" cx="60" cy="44" r="15" />
          <circle className="ea-ghost" cx="100" cy="37" r="8" />
          <circle className="ea-ghost" cx="22" cy="54" r="6" />
        </>
      )}
      {kind === 'calls' && (
        <>
          <g className="ea-dots">{dots(60, 52, 34, 13, Math.PI, Math.PI * 2)}</g>
          <circle className="ea-you" cx="26" cy="52" r="11" />
          <circle className="ea-them" cx="94" cy="52" r="11" />
        </>
      )}
      {kind === 'notes' && (
        <>
          <path className="ea-bubble" d="M22 16h66a10 10 0 0 1 10 10v22a10 10 0 0 1-10 10H50l-14 11V58H22a10 10 0 0 1-10-10V26a10 10 0 0 1 10-10z" />
          <g className="ea-bars">
            {[6, 12, 18, 10, 16, 8, 13, 6].map((h, i) => (
              <rect key={i} x={30 + i * 7} y={37 - h / 2} width="3" height={h} rx="1.5" />
            ))}
          </g>
          <circle className="ea-them" cx="104" cy="16" r="6" />
        </>
      )}
      {kind === 'search' && (
        <>
          <g className="ea-dots">{dots(52, 38, 24, 18)}</g>
          <circle className="ea-ring" cx="52" cy="36" r="18" />
          <path className="ea-handle" d="M65 49l16 16" />
          <circle className="ea-them" cx="96" cy="18" r="4" />
        </>
      )}
    </svg>
  )
}

/**
 * An empty list that still says something: a small drawing, one line about
 * what will show up here, and (optionally) the next thing to do.
 */
export function EmptyState({
  art,
  children,
  action,
  aside,
  compact = false,
}: {
  art: EmptyArt
  children: ReactNode
  action?: ReactNode
  aside?: ReactNode
  compact?: boolean
}) {
  if (aside) {
    return (
      <div className={`empty-state has-aside${compact ? ' compact' : ''}`}>
        <div className="empty-primary">
          <Art kind={art} />
          <div className="empty-copy">{children}</div>
          {action && <div className="empty-action">{action}</div>}
        </div>
        <div className="empty-secondary">{aside}</div>
      </div>
    )
  }
  return (
    <div className={`empty-state${compact ? ' compact' : ''}`}>
      <Art kind={art} />
      <div className="empty-copy">{children}</div>
      {action && <div className="empty-action">{action}</div>}
    </div>
  )
}

export interface Tile {
  icon: ReactNode
  title: string
  text: ReactNode
}

/** Small cards that explain a page before it has anything of its own to show. */
export function Tiles({ label, items }: { label: string; items: Tile[] }) {
  return (
    <ul className="page-tiles" aria-label={label}>
      {items.map((t) => (
        <li key={t.title} className="page-tile">
          <span className="page-tile-icon" aria-hidden="true">
            {t.icon}
          </span>
          <strong>{t.title}</strong>
          <span>{t.text}</span>
        </li>
      ))}
    </ul>
  )
}

/** Just the drawing, for blocks that already have their own words and buttons (FAQ search). */
export function EmptyArtOnly({ art = 'search' }: { art?: EmptyArt }) {
  return <Art kind={art} />
}
