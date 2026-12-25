/** The landing's turn diagram, shared by the 3D scene and its SVG fallback. No three.js here. */

/** Half the length of the spoken phrase; the translation ring stands at x = 0. */
export const PHRASE = 1.9
/** Seconds for one crossing. */
const TURN = 6

/** Where the middle of the phrase is after `s` seconds, crossing from -reach to reach. */
export function phraseAt(s: number, reach: number): number {
  return ((s % TURN) / TURN) * 2 * reach - reach
}

/** Loudness 0..1 at `u`, measured from the middle of the phrase. It never changes, so the same voice comes out. */
export function voiceShape(u: number): number {
  if (Math.abs(u) >= PHRASE) return 0
  const fade = Math.cos((u / PHRASE) * (Math.PI / 2))
  const beat = Math.abs(Math.sin(u * 4.3 + 0.8) * 0.6 + Math.sin(u * 9.1) * 0.4)
  return fade * (0.25 + 0.75 * beat)
}
