import { useId } from 'react'

/** The Saath mark: two speech rings that overlap, orange for you and amber for them, sharing a solid middle. */
export function Mark({ size = 28, animate = false }: { size?: number; animate?: boolean }) {
  const id = useId().replace(/:/g, '')
  return (
    <svg
      width={size}
      height={size}
      viewBox="6 9 52 52"
      aria-hidden="true"
      className={animate ? 'mark breathe' : 'mark'}
      style={{ flex: 'none' }}
    >
      <defs>
        <clipPath id={`${id}k`}>
          <circle cx="24" cy="29" r="14.5" />
        </clipPath>
      </defs>
      <circle cx="40" cy="35" r="14.5" style={{ fill: 'var(--them)' }} clipPath={`url(#${id}k)`} />
      <g fill="none" strokeWidth="4.5" strokeLinejoin="round" strokeLinecap="round">
        <circle cx="24" cy="29" r="14.5" style={{ stroke: 'var(--you)' }} />
        <path d="M14.5 39.5 L10 49 L21 42.6" style={{ stroke: 'var(--you)' }} />
        <circle cx="40" cy="35" r="14.5" style={{ stroke: 'var(--them)' }} />
        <path d="M49.5 45.5 L54 55 L43 48.6" style={{ stroke: 'var(--them)' }} />
      </g>
    </svg>
  )
}
