// @vitest-environment jsdom
import { afterEach, expect, it } from 'vitest'
import { loadTheme, saveTheme } from './storage'
import { applyTheme, paletteKey } from './theme'

afterEach(() => localStorage.clear())

it('paints the page, the browser bar and the tab icon, and goes back to Ember', () => {
  document.head.innerHTML =
    '<meta name="theme-color" content=""><link rel="icon" type="image/svg+xml" href="/favicon.svg">'
  const look = () => [
    document.documentElement.dataset.theme,
    paletteKey(),
    document.querySelector('meta')!.getAttribute('content'),
    document.querySelector('link')!.getAttribute('href'),
  ]
  applyTheme({ colour: 'dusk', mode: 'light' })
  expect(look()).toEqual(['light', 'dusk-light', '#F5F1FF', '/favicon-dusk.svg'])
  applyTheme({ colour: 'fern', mode: 'dark' })
  expect(look()).toEqual(['dark', 'fern-dark', '#0C1A13', '/favicon-fern.svg'])
  applyTheme({ colour: 'ember', mode: 'dark' })
  expect(look()).toEqual(['dark', 'ember', '#1B1310', '/favicon.svg'])
})

it('remembers the colour and the mode', () => {
  saveTheme({ colour: 'bloom', mode: 'dark' })
  expect(loadTheme()).toEqual({ colour: 'bloom', mode: 'dark' })
})

it.each([
  ['dark', 'ember', 'dark'],
  ['light', 'ember', 'light'],
  ['fern', 'fern', 'light'],
  ['bloom', 'bloom', 'light'],
  ['dusk', 'dusk', 'dark'],
  ['', 'ember', 'light'],
  ['toString', 'ember', 'light'],
  ['fern-blue', 'ember', 'light'],
])('reads the older or unknown saved theme %s', (saved, colour, mode) => {
  localStorage.setItem('saath.theme', saved)
  expect(loadTheme()).toEqual({ colour, mode })
})
