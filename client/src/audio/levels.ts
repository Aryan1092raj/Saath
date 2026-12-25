/** Seconds covered by each value in a loudness envelope. */
export const LEVEL_HOP_SECONDS = 0.04

/**
 * Turns PCM samples into a loudness envelope: one 0..1 value per hop, scaled
 * so normal speech fills most of the range. Used only to animate visuals.
 */
export function loudnessEnvelope(samples: Float32Array, sampleRate: number, hopSeconds = LEVEL_HOP_SECONDS): Float32Array {
  const hop = Math.max(1, Math.round(sampleRate * hopSeconds))
  const out = new Float32Array(Math.ceil(samples.length / hop))
  let peak = 0
  for (let i = 0; i < out.length; i++) {
    const start = i * hop
    const end = Math.min(samples.length, start + hop)
    let sum = 0
    for (let j = start; j < end; j++) sum += samples[j] * samples[j]
    const v = Math.sqrt(sum / Math.max(1, end - start))
    out[i] = v
    if (v > peak) peak = v
  }
  if (peak <= 1e-5) return out.fill(0)
  // Normalise to the clip's own peak, with a gentle curve so quiet syllables still show.
  for (let i = 0; i < out.length; i++) out[i] = Math.min(1, Math.pow(out[i] / peak, 0.7))
  return out
}

/** Value of an envelope at a playback time, 0 outside the clip. */
export function levelAt(envelope: Float32Array | null | undefined, seconds: number, hopSeconds = LEVEL_HOP_SECONDS): number {
  if (!envelope || envelope.length === 0 || !Number.isFinite(seconds) || seconds < 0) return 0
  const i = Math.floor(seconds / hopSeconds)
  return i < envelope.length ? envelope[i] : 0
}
