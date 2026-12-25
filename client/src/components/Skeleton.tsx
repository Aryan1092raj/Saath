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
