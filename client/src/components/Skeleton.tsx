import type { ReactNode } from 'react'

/**
 * Shimmering placeholder rows while a list loads. The visible shapes are
 * decorative; screen readers hear the label once.
 */
export function SkeletonList({ rows = 3, label = 'Loading…', avatar = false }: { rows?: number; label?: string; avatar?: boolean }) {
  return (
    <div className="skeleton-list" role="status" aria-busy="true">
      <span className="sr-only">{label}</span>
      {Array.from({ length: rows }, (_, i) => (
        <div className="skeleton-row" key={i} aria-hidden="true" style={{ ['--i' as string]: i }}>
          {avatar && <span className="skeleton skeleton-avatar" />}
          <span className="skeleton-lines">
            <span className="skeleton skeleton-line" />
            <span className="skeleton skeleton-line short" />
          </span>
        </div>
      ))}
    </div>
  )
}

/** Wraps shapes that match a loading layout. The label is read out once; the shapes are hidden from screen readers. */
export function SkeletonGroup({ label, className = '', children }: { label: string; className?: string; children: ReactNode }) {
  return (
    <div className={`skeleton-group ${className}`.trim()} role="status" aria-busy="true">
      <span className="sr-only">{label}</span>
      <div className="skeleton-shapes" aria-hidden="true">
        {children}
      </div>
    </div>
  )
}

/** One grey shape. Sizes are CSS lengths, so a shape can match the text or button it stands for. */
export function Bone({ w = '100%', h = '1em', round = false }: { w?: string; h?: string; round?: boolean }) {
  return <span className={`skeleton skeleton-bone${round ? ' round' : ''}`} style={{ width: w, height: h }} />
}

/** A card with a title and a few lines. */
export function BoneCard({ lines = 2, avatar = false, button = false }: { lines?: number; avatar?: boolean; button?: boolean }) {
  return (
    <div className="card skeleton-card">
      <div className="skeleton-row">
        {avatar && <span className="skeleton skeleton-avatar" />}
        <Bone w="45%" h="1.2em" />
      </div>
      {Array.from({ length: lines }, (_, i) => (
        <Bone key={i} w={i === lines - 1 ? '60%' : '90%'} h="0.8em" />
      ))}
      {button && <Bone w="9em" h="48px" />}
    </div>
  )
}

export type PageShape = 'list' | 'cards' | 'form' | 'chat' | 'article' | 'call'

/** The whole page, while its code is still on the way. */
export function SkeletonPage({ shape }: { shape: PageShape }) {
  return (
    <SkeletonGroup label="Loading…" className={`skeleton-page is-${shape}`}>
      {shape === 'call' ? <Bone h="min(40vh, 320px)" /> : <Bone w="min(60%, 16em)" h="2em" />}
      {shape === 'list' && [0, 1, 2].map((i) => <BoneCard key={i} avatar lines={1} />)}
      {shape === 'cards' && [0, 1].map((i) => <BoneCard key={i} button />)}
      {shape === 'form' && [0, 1, 2].map((i) => <Bone key={i} h="56px" />)}
      {shape === 'article' && [0, 1, 2].map((i) => <BoneCard key={i} lines={4} />)}
      {(shape === 'chat' || shape === 'call') &&
        ['62%', '48%', '70%'].map((w, i) => (
          <div key={w} className={i === 1 ? 'skeleton-bubble mine' : 'skeleton-bubble'}>
            <Bone w={w} h="3.4em" />
          </div>
        ))}
    </SkeletonGroup>
  )
}
