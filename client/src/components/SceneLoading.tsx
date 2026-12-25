/**
 * Shown over a scene's fallback while its 3D chunk downloads: one small
 * halftone dot that pulses, so the swap to 3D doesn't look like a glitch.
 */
export function SceneLoading() {
  return <span className="scene-loading" aria-hidden="true" />
}
