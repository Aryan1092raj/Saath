import { lazy, useRef } from 'react'
import { useOrbitControl } from '../hooks/useOrbitControl'
import { BRIDGE_ORBIT } from '../three/interaction'
import type { Keepsake } from '../three/KeepsakeScene'
import { useOnScreen, useReducedMotion } from '../three/support'
import { OccasionIcon } from './OccasionIcon'
import { Scene3D } from './Scene3D'
import { SceneLoading } from './SceneLoading'

const KeepsakeScene = lazy(() => import('../three/KeepsakeScene'))

/** Shown when the device can't draw 3D. */
function Flat({ what }: { what: Keepsake }) {
  if (what === 'diya') return <OccasionIcon occasion="diwali" className="keepsake-flat" />
  return (
    <svg className="keepsake-flat" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round">
      <path d="M12 6.5C10 5 6.5 4.5 3 5v13c3.5-.5 7 0 9 1.5 2-1.5 5.5-2 9-1.5V5c-3.5-.5-7 0-9 1.5zM12 6.5v13" />
    </svg>
  )
}

/** The picture beside a page heading: a lamp for wishes, a book for the memory book. Decoration; dragging turns it. */
export function Keepsake3D({ what }: { what: Keepsake }) {
  const reduced = useReducedMotion()
  const box = useRef<HTMLDivElement>(null)
  const active = useOnScreen(box)
  const { ctl } = useOrbitControl(box, { options: BRIDGE_ORBIT, reduced, parallax: true })
  return (
    <div ref={box} className="keepsake" aria-hidden="true">
      <Scene3D
        fallback={<Flat what={what} />}
        loading={<SceneLoading />}
        render={(onLost, dpr) => <KeepsakeScene what={what} reduced={reduced} active={active} dpr={dpr} onLost={onLost} control={ctl} />}
      />
    </div>
  )
}
