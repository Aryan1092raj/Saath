import type { RootState } from '@react-three/fiber'

/** Props every lazy scene takes from its wrapper component. */
export interface SceneProps {
  /** On screen and the tab visible; false stops the render loop. */
  active: boolean
  /** prefers-reduced-motion: draw a still frame. */
  reduced: boolean
  /** Pixel ratio range, from sceneDpr(). */
  dpr?: [number, number]
  /** Called when the GL context is lost, so the wrapper can switch to its fallback. */
  onLost?: () => void
}

/** Never render when hidden, render on demand when still, otherwise every frame. */
export function frameloopFor(active: boolean, reduced: boolean): 'never' | 'demand' | 'always' {
  if (!active) return 'never'
  return reduced ? 'demand' : 'always'
}

/** Transparent clear colour, and a lost context hands over to the fallback. */
export function onSceneCreated(onLost?: () => void, extra?: (state: RootState) => void) {
  return (state: RootState) => {
    state.gl.setClearColor(0x000000, 0)
    state.gl.domElement.addEventListener('webglcontextlost', (e) => {
      e.preventDefault()
      // A canvas already off the page was closed by React (left the screen, new theme), not lost.
      if (state.gl.domElement.isConnected) onLost?.()
    })
    extra?.(state)
  }
}
