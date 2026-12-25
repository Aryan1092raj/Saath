/** The colour sets, each with a dark and a light page. The rest of their colours live in styles.css; Ember is the original. */
export const COLOURS = {
  ember: { label: 'Ember', dark: '#1B1310', light: '#FBF1E8' },
  fern: { label: 'Fern', dark: '#0C1A13', light: '#EDF6EF' },
  bloom: { label: 'Bloom', dark: '#1F0D16', light: '#FFF1F6' },
  dusk: { label: 'Dusk', dark: '#16112A', light: '#F5F1FF' },
} as const

export type Colour = keyof typeof COLOURS
export type Mode = 'dark' | 'light'
export interface Theme {
  colour: Colour
  mode: Mode
}

/** Reads a saved theme like "fern-dark". Also reads the older single names; anything else is Ember light. */
export function parseTheme(saved: string | null | undefined): Theme {
  const older: Record<string, string> = { dark: 'ember-dark', light: 'ember-light', fern: 'fern-light', bloom: 'bloom-light', dusk: 'dusk-dark' }
  const [, colour, mode] = /^(ember|fern|bloom|dusk)-(dark|light)$/.exec(older[saved ?? ''] ?? saved ?? '') ?? []
  return colour ? { colour: colour as Colour, mode: mode as Mode } : { colour: 'ember', mode: 'light' }
}

/** Paints a theme: page colours, the browser's own bar, and the tab icon. */
export function applyTheme({ colour, mode }: Theme): void {
  const root = document.documentElement
  root.dataset.theme = mode
  if (colour === 'ember') delete root.dataset.palette
  else root.dataset.palette = colour
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', COLOURS[colour][mode])
  document
    .querySelector('link[rel="icon"][type="image/svg+xml"]')
    ?.setAttribute('href', colour === 'ember' ? '/favicon.svg' : `/favicon-${colour}.svg`)
}

/**
 * The palette in use. 3D scenes read their colours once, so they use it as a key to start again when it changes.
 * Ember's scenes look the same in dark and light, so it needs no mode.
 */
export function paletteKey(): string {
  const { palette, theme } = document.documentElement.dataset
  return palette ? `${palette}-${theme}` : 'ember'
}

/** A theme colour for code that can't use CSS variables. `ember` is used where the stylesheet isn't loaded. */
export function shade(variable: `--${string}`, ember: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(variable).trim() || ember
}
