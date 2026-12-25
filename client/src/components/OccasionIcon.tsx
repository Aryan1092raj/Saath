import type { ReactNode, SVGProps } from 'react'

type P = SVGProps<SVGSVGElement>
const base = {
  width: 24,
  height: 24,
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.8,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
  'aria-hidden': true,
}

/** Line icons in the Ember style, one per occasion. */
const PATHS: Record<string, ReactNode> = {
  // A burst of sparks.
  new_year: (
    <>
      <path d="M12 3v4M12 17v4M3 12h4M17 12h4M5.6 5.6l2.8 2.8M15.6 15.6l2.8 2.8M18.4 5.6l-2.8 2.8M8.4 15.6l-2.8 2.8" />
      <circle cx="12" cy="12" r="1.6" />
    </>
  ),
  // A diya with its flame.
  diwali: (
    <>
      <path d="M3.5 14h17c-.8 3.4-4.4 5.5-8.5 5.5S4.3 17.4 3.5 14Z" />
      <path d="M12 4c1.6 2 2.2 3.4 2.2 4.6A2.2 2.2 0 0 1 12 10.8a2.2 2.2 0 0 1-2.2-2.2C9.8 7.4 10.4 6 12 4Z" />
      <path d="M12 10.8V14" />
    </>
  ),
  // Crescent and star.
  eid: (
    <>
      <path d="M15.5 4.2A8 8 0 1 0 19.8 15 6.5 6.5 0 0 1 15.5 4.2Z" />
      <path d="M18 6.5l.6 1.3 1.4.2-1 1 .2 1.4-1.2-.7-1.2.7.2-1.4-1-1 1.4-.2Z" />
    </>
  ),
  // A tree with a star.
  christmas: (
    <>
      <path d="M12 4l-6 8h3l-4 6h14l-4-6h3Z" />
      <path d="M12 18v3" />
    </>
  ),
  // A pot boiling over.
  pongal: (
    <>
      <path d="M6 11h12l-1 6.5a3 3 0 0 1-3 2.5h-4a3 3 0 0 1-3-2.5Z" />
      <path d="M5 11h14M8.5 8c0-1.5 1.5-1.5 1.5-3M12 8c0-1.5 1.5-1.5 1.5-3M15.5 8c0-1.2 1-1.5 1-2.5" />
    </>
  ),
  // A pookalam flower.
  onam: (
    <>
      <circle cx="12" cy="12" r="2.2" />
      <path d="M12 3.5c1.6 2 1.6 4 0 6.3-1.6-2.3-1.6-4.3 0-6.3ZM12 20.5c-1.6-2-1.6-4 0-6.3 1.6 2.3 1.6 4.3 0 6.3ZM3.5 12c2-1.6 4-1.6 6.3 0-2.3 1.6-4.3 1.6-6.3 0ZM20.5 12c-2 1.6-4 1.6-6.3 0 2.3-1.6 4.3-1.6 6.3 0Z" />
    </>
  ),
  // A dhol drum.
  bihu: (
    <>
      <ellipse cx="7" cy="12" rx="2.5" ry="5" />
      <path d="M7 7h10M7 17h10" />
      <ellipse cx="17" cy="12" rx="2.5" ry="5" />
      <path d="M9.5 9l5 6M9.5 15l5-6" />
    </>
  ),
  // A bonfire.
  lohri: (
    <>
      <path d="M12 3c2.8 3 4.5 5.2 4.5 8a4.5 4.5 0 0 1-9 0c0-1.8.9-3.3 2.2-4.6.2 1.4.9 2.3 1.8 2.6-.3-2.2.1-4 .5-6Z" />
      <path d="M5 21l14-4M19 21L5 17" />
    </>
  ),
  // A trident with a lamp glow.
  durga_puja: (
    <>
      <path d="M12 21V6M7 4v4a5 5 0 0 0 10 0V4M12 3v3" />
      <path d="M9 18h6" />
    </>
  ),
  // A cake with a candle.
  birthday: (
    <>
      <path d="M4 20h16v-6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2Z" />
      <path d="M4 16c1.4 1 2.6 1 4 0s2.6-1 4 0 2.6 1 4 0 2.6-1 4 0M12 12V8" />
      <path d="M12 3.5c.9 1 1.2 1.8 1.2 2.4a1.2 1.2 0 0 1-2.4 0c0-.6.3-1.4 1.2-2.4Z" />
    </>
  ),
  // Two rings.
  anniversary: (
    <>
      <circle cx="9" cy="14" r="5" />
      <circle cx="15" cy="14" r="5" />
      <path d="M10 5l2-2 2 2-2 2Z" />
    </>
  ),
  // A heart.
  just_because: <path d="M12 20s-7.5-4.4-7.5-10A4.2 4.2 0 0 1 12 7.6 4.2 4.2 0 0 1 19.5 10c0 5.6-7.5 10-7.5 10Z" />,
}

export function OccasionIcon({ occasion, ...p }: { occasion: string } & P) {
  return (
    <svg {...base} {...p}>
      {PATHS[occasion] ?? PATHS.just_because}
    </svg>
  )
}

export function hasOccasionIcon(occasion: string): boolean {
  return occasion in PATHS
}

/** Small icons for the memory book's item kinds. */
const KIND_PATHS: Record<string, ReactNode> = {
  call: <path d="M6.5 3.5h3l1.5 4-2 1.5a11 11 0 0 0 6 6l1.5-2 4 1.5v3a2 2 0 0 1-2 2A16.5 16.5 0 0 1 4.5 5.5a2 2 0 0 1 2-2Z" />,
  note: (
    <>
      <rect x="9" y="3" width="6" height="11" rx="3" />
      <path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21" />
    </>
  ),
  letter: (
    <>
      <rect x="3.5" y="5.5" width="17" height="13" rx="2" />
      <path d="M4 7l8 6 8-6" />
    </>
  ),
  photo: (
    <>
      <rect x="3.5" y="5" width="17" height="14" rx="2" />
      <circle cx="9" cy="10" r="1.8" />
      <path d="M20.5 16l-5-5-8.5 8" />
    </>
  ),
  wish: PATHS.just_because,
  health: <path d="M3 12.5h4l2.5-6.5 4.5 12 2.5-5.5H21" />,
  low_mood: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M8.5 16c.9-1.3 2.1-2 3.5-2s2.6.7 3.5 2M9 9.5v.5M15 9.5v.5" />
    </>
  ),
  follow_up: <path d="M6 21V4M6 4.5h11.5l-2.5 4 2.5 4H6" />,
  safety: <path d="M12 4l9 16H3zM12 10v4.5M12 17.2v.1" />,
  care: <path d="M12 2.5l8 3v6c0 5-3.4 8.6-8 10-4.6-1.4-8-5-8-10v-6zM8.5 12l2.5 2.5 4.5-5" />,
}

export function KindIcon({ kind, ...p }: { kind: string } & P) {
  return (
    <svg {...base} {...p}>
      {KIND_PATHS[kind] ?? KIND_PATHS.wish}
    </svg>
  )
}
