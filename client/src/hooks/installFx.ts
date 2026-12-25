import { installClickBurst } from './clickBurst'
import { createFrameLoop, frameLoop, type FrameLoop } from './frameLoop'
import { installScrollFx } from './scrollFx'
import { cursorAllowed, motionFxAllowed, motionReduced, onFxEnvChange, pointerFxAllowed } from './fxEnv'

export interface FxHandle {
  /** Which groups are on right now. */
  readonly pointer: boolean
  readonly burst: boolean
  /** Settles once the pointer group's chunk has loaded (or was not needed). */
  readonly ready: Promise<void>
  destroy(): void
}

/**
 * Mounts the global decorative effects once (from main.tsx):
 * - pointer group (cursor, magnetic buttons, card tilt): mouse or trackpad and
 *   motion allowed, the cursor also off in forced-colors mode. Lazy-loaded;
 * - click bursts: motion allowed (touch too);
 * - scroll progress and back to top: always (no animation of their own).
 * Groups switch on and off live when the media queries change. All pointer
 * effects share one frame loop that idles when nothing moves and pauses while
 * the tab is hidden.
 */
export function installFx(loop: FrameLoop = typeof requestAnimationFrame === 'function' ? frameLoop() : createFrameLoop({ raf: () => 0, caf: () => undefined })): FxHandle {
  let pointerOff: (() => void) | null = null
  let burstOff: (() => void) | null = null
  let withCursor = false
  let loading = false
  let destroyed = false
  let ready: Promise<void> = Promise.resolve()

  const loadPointer = () => {
    loading = true
    ready = import('./pointerFx')
      .then(({ installPointerFx }) => {
        loading = false
        // Things may have changed while the chunk loaded.
        if (destroyed || pointerOff || !pointerFxAllowed()) return
        withCursor = cursorAllowed()
        pointerOff = installPointerFx(loop, withCursor)
      })
      .catch((err: unknown) => {
        loading = false
        console.warn('Pointer effects failed to load', err)
      })
  }

  const apply = () => {
    // Forced colors switched while the group was on: rebuild it with or without the cursor.
    if (pointerOff && (withCursor !== cursorAllowed() || !pointerFxAllowed())) {
      pointerOff()
      pointerOff = null
    }
    if (pointerFxAllowed() && !pointerOff && !loading) loadPointer()
    if (motionFxAllowed() && !burstOff) burstOff = installClickBurst()
    else if (!motionFxAllowed() && burstOff) {
      burstOff()
      burstOff = null
    }
  }

  apply()
  const scrollOff = installScrollFx(loop, { reduced: motionReduced })
  const envOff = onFxEnvChange(apply)

  return {
    get pointer() {
      return pointerOff !== null
    },
    get burst() {
      return burstOff !== null
    },
    get ready() {
      return ready
    },
    destroy() {
      destroyed = true
      envOff()
      scrollOff()
      pointerOff?.()
      burstOff?.()
      pointerOff = burstOff = null
    },
  }
}
