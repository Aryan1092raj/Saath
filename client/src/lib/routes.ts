/**
 * Saath is one screen machine (App.tsx), not a router. Only a few public pages have their
 * own address: each opens over any screen from the hash (#faq) and can also be linked to
 * at its own path (/faq), which the server answers with the app (backend/app/web.py,
 * CLIENT_PAGES). Any other path shows the "page not found" screen.
 */
export const PAGES = ['guide', 'faq', 'privacy', 'terms', 'sarvam'] as const
export type Page = (typeof PAGES)[number]

export const SCREEN_PATHS = {
  home: '/', family: '/family', contacts: '/contacts', chats: '/chats', care: '/care',
  'family-time': '/find-a-time', schedules: '/planned-calls', letters: '/letters',
  wishes: '/wishes', notes: '/voice-notes', history: '/past-calls',
  'memory-book': '/memory-book', settings: '/settings',
} as const
export type AddressedScreen = keyof typeof SCREEN_PATHS
export const CLIENT_PATHS = ['', ...Object.values(SCREEN_PATHS).filter((path) => path !== '/').map((path) => path.slice(1)), ...PAGES]

const screenByPath = new Map<string, AddressedScreen>(Object.entries(SCREEN_PATHS).map(([screen, path]) => [path, screen as AddressedScreen]))

export function screenFromPath(pathname: string): AddressedScreen | null {
  return screenByPath.get(pathname.replace(/\/+$/, '') || '/') ?? null
}

export function isPage(v: string): v is Page {
  return (PAGES as readonly string[]).includes(v)
}

/** Paths worth listing in the sitemap: the landing page and the public pages. */
export const PUBLIC_PATHS = ['/', ...PAGES.map((p) => `/${p}`)]

function pagePath(pathname: string): string {
  return pathname.replace(/\/+$/, '').replace(/^\//, '')
}

/** The page the address asks for: the hash first (in-app links), then the path (shared links). */
export function pageFromLocation(loc: Pick<Location, 'hash' | 'pathname'> = window.location): Page | null {
  const h = loc.hash.replace(/^#/, '')
  if (isPage(h)) return h
  const p = pagePath(loc.pathname)
  return isPage(p) ? p : null
}

/** True for paths the app answers: the root, index.html, and the public pages. */
export function isKnownPath(pathname: string = window.location.pathname): boolean {
  const p = pagePath(pathname)
  return p === '' || p === 'index.html' || isPage(p) || screenFromPath(pathname) !== null
}

/** True when the path itself (not the hash) names a page, as in a shared /privacy link. */
export function pageInPath(pathname: string = window.location.pathname): boolean {
  return isPage(pagePath(pathname))
}
