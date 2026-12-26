import { Component, Fragment, Suspense, useState, type ReactNode } from 'react'
import { paletteKey } from '../lib/theme'
import { canUse3D, isLowEnd, markWebGLBroken, SCENE_DPR } from '../three/support'

class Boundary extends Component<{ fallback: ReactNode; onError: () => void; children: ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  componentDidCatch() {
    this.props.onError()
  }
  render() {
    return this.state.failed ? this.props.fallback : this.props.children
  }
}

/**
 * Renders a lazily loaded three.js scene, or the given fallback when WebGL is
 * missing, the device is low end, while the chunk loads, or after the scene
 * crashes or loses its context. `flat` forces the fallback, for places where a
 * second canvas would be wasted (a dialog over a scene, for example).
 */
export function Scene3D({
  fallback,
  render,
  flat = false,
  anyDevice = false,
  loading,
}: {
  fallback: ReactNode
  render: (onLost: () => void, dpr: [number, number]) => ReactNode
  flat?: boolean
  /** Draw the scene on low-end devices too, at a lower resolution. */
  anyDevice?: boolean
  /** Drawn over the fallback while the scene's chunk loads (e.g. <SceneLoading />). */
  loading?: ReactNode
}) {
  const [ok, setOk] = useState(() => canUse3D(anyDevice))
  const lost = () => {
    markWebGLBroken()
    setOk(false)
  }
  if (!ok || flat) return <>{fallback}</>
  return (
    <Boundary fallback={fallback} onError={lost}>
      <Suspense
        fallback={
          <>
            {fallback}
            {loading}
          </>
        }
      >
        <Fragment key={paletteKey()}>{render(lost, isLowEnd() ? [1, 1] : SCENE_DPR)}</Fragment>
      </Suspense>
    </Boundary>
  )
}
