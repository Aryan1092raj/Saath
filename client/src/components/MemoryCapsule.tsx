import { lazy, useRef } from 'react'
import { CAPSULE } from '../three/depth'
import { useOnScreen, useReducedMotion } from '../three/support'
import { Scene3D } from './Scene3D'
import { SceneLoading } from './SceneLoading'

const CapsuleScene = lazy(() => import('../three/CapsuleScene'))

/** CSS version: two halves of a capsule part, a glow rises between them. */
function CapsuleFallback() {
  return (
    <div className="capsule-fallback" aria-hidden="true">
      <span className="capsule-glow" />
      <span className="capsule-half capsule-top" />
      <span className="capsule-half capsule-bottom" />
    </div>
  )
}

/**
 * The call memory's capsule: it waits out the summary's opening burst, then
 * its two halves part and a glow and a few motes rise out, just as the memory
 * text below rises into place (same timing, `CAPSULE`). Decorative.
 */
export function MemoryCapsule() {
  const reduced = useReducedMotion()
  const box = useRef<HTMLDivElement>(null)
  const active = useOnScreen(box)
  return (
    <div
      ref={box}
      className="memory-capsule"
      aria-hidden="true"
      style={{ ['--open-at' as string]: `${CAPSULE.openAt}s`, ['--emerge-at' as string]: `${CAPSULE.emergeAt}s` }}
    >
      <Scene3D
        fallback={<CapsuleFallback />}
        loading={<SceneLoading />}
        render={(onLost, dpr) => <CapsuleScene reduced={reduced} active={active} dpr={dpr} onLost={onLost} />}
      />
    </div>
  )
}
