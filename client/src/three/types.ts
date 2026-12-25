import type { Tone } from '../lib/group'

/** Who the call orb is showing: you, another person in their own colour, a turn being
 * translated, or nobody. */
export type OrbMode = 'idle' | Tone | 'thinking'

/** Modes where someone else is speaking (the orb's rings ripple out). */
export const SPEAKER_MODES: readonly OrbMode[] = ['them', 'm3', 'm4', 'm5', 'm6', 'm7', 'm8']
