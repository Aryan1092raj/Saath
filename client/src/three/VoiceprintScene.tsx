import { useEffect, useMemo, useRef } from 'react'
import { Canvas, useFrame, useThree } from '@react-three/fiber'
import { BufferAttribute, BufferGeometry, Color, ShaderMaterial, TorusGeometry, type Group, type Mesh } from 'three'
import { onSceneCreated, type SceneProps } from './canvas'
import { AMBIENT_FPS, demandFrameloop, motionFps, useDemandLoop } from './demand'
import { printDotsVertex, printTubeShaders } from './depthShaders'
import { HALFTONE_FRAGMENT, PALETTES, pointsMaterial } from './shaders'

export type PrintState = 'idle' | 'recording' | 'done'

export interface VoiceprintSceneProps extends SceneProps {
  state: PrintState
  /** One level (0..1, already shaped) per bin round the ring; read every frame, never copied. */
  bins: Float32Array
  /** How far round the sweep has got, 0..1. */
  sweep: number
  /** Spin on its own (the guide's demo). */
  spin?: boolean
}

export const PRINT_MAJOR = 1.02
const SPOKE_DOTS = 5

export function makePrintMeshes(bins: Float32Array) {
  const n = bins.length
  const tubeGeo = new TorusGeometry(PRINT_MAJOR, 1, 16, 192)
  const spokes = new Float32Array(n * SPOKE_DOTS * 2)
  for (let i = 0; i < n; i++) for (let k = 0; k < SPOKE_DOTS; k++) spokes.set([i / n, k / (SPOKE_DOTS - 1)], (i * SPOKE_DOTS + k) * 2)
  const dotsGeo = new BufferGeometry()
  dotsGeo.setAttribute('position', new BufferAttribute(new Float32Array(n * SPOKE_DOTS * 3), 3))
  dotsGeo.setAttribute('aSpoke', new BufferAttribute(spokes, 2))
  const tube = new ShaderMaterial({
    uniforms: {
      uSolid: { value: 0 },
      uMajor: { value: PRINT_MAJOR },
      uTime: { value: 0 },
      uLevels: { value: bins },
      uA: { value: new Color(PALETTES.you.a) },
      uB: { value: new Color(PALETTES.them.b) },
      uRim: { value: new Color(PALETTES.idle.rim) },
      uPixel: { value: 1 },
      uGlow: { value: 0.2 },
    },
    ...printTubeShaders(),
  })
  const dots = pointsMaterial(
    printDotsVertex(),
    {
      uPixel: { value: 1 },
      uMajor: { value: PRINT_MAJOR },
      uSweep: { value: 0 },
      uFade: { value: 1 },
      uLevels: { value: bins },
      uA: { value: new Color(PALETTES.you.a) },
      uB: { value: new Color(PALETTES.them.b) },
    },
    false,
    HALFTONE_FRAGMENT,
  )
  return {
    tubeGeo,
    dotsGeo,
    tube,
    dots,
    dispose() {
      tubeGeo.dispose()
      dotsGeo.dispose()
      tube.dispose()
      dots.dispose()
    },
  }
}

/** The voiceprint as meshes, for this scene and the guide's vignette. */
export function Voiceprint({ state, bins, sweep, reduced, active, spin = false }: Omit<VoiceprintSceneProps, 'onLost' | 'dpr'>) {
  const group = useRef<Group>(null)
  const tubeRef = useRef<Mesh>(null)
  const dpr = useThree((s) => s.viewport.dpr)
  const m = useMemo(() => makePrintMeshes(bins), [bins])
  useEffect(() => () => m.dispose(), [m])

  const s = useRef({ t: 0, solid: state === 'done' ? 1 : 0, fade: 1, turn: 0 })
  const live = useRef({ state, sweep })
  live.current = { state, sweep }

  const kick = useDemandLoop(active, () => {
    const st = s.current
    const want = live.current.state === 'done' ? 1 : 0
    if (live.current.state === 'recording') return reduced ? AMBIENT_FPS : motionFps()
    if (Math.abs(st.solid - want) > 0.002) return reduced ? 0 : motionFps()
    if ((live.current.state === 'done' || spin) && !reduced) return AMBIENT_FPS
    return 0
  })
  useEffect(() => kick.current(), [state, sweep, kick])

  useFrame((_, delta) => {
    const st = s.current
    const dt = Math.min(delta, 0.1)
    const want = state === 'done' ? 1 : 0
    if (reduced) st.solid = want
    else st.solid += (want - st.solid) * (1 - Math.exp(-dt * (want ? 2.6 : 6)))
    st.fade = 1 - st.solid * 0.8
    if (!reduced) st.t += dt
    m.tube.uniforms.uSolid.value = st.solid
    m.tube.uniforms.uTime.value = st.t
    m.tube.uniforms.uPixel.value = dpr
    m.tube.uniforms.uGlow.value = 0.15 + st.solid * 0.35
    // three re-uploads uniform arrays on every draw, so the live bins show without copying
    m.dots.uniforms.uSweep.value = state === 'done' ? 1 : sweep
    m.dots.uniforms.uFade.value = st.fade
    m.dots.uniforms.uPixel.value = dpr
    if (tubeRef.current) tubeRef.current.visible = st.solid > 0.01
    const g = group.current
    if (g) {
      if ((state === 'done' || spin) && !reduced) st.turn += dt * 0.35
      g.rotation.x = -0.55 * st.solid
      g.rotation.y = st.turn * st.solid
      g.scale.setScalar(1 + 0.05 * st.solid)
    }
  })

  return (
    <group ref={group}>
      <mesh ref={tubeRef} geometry={m.tubeGeo} material={m.tube} />
      <points geometry={m.dotsGeo} material={m.dots} frustumCulled={false} />
    </group>
  )
}

export default function VoiceprintScene({ active, reduced, onLost, dpr = [1, 2], ...rest }: VoiceprintSceneProps) {
  return (
    <Canvas
      className="print-canvas"
      dpr={dpr}
      flat
      frameloop={demandFrameloop(active)}
      camera={{ position: [0, 0, 5], fov: 40 }}
      gl={{ alpha: true, antialias: true }}
      style={{ pointerEvents: 'none' }}
      aria-hidden="true"
      onCreated={onSceneCreated(onLost)}
    >
      <Voiceprint active={active} reduced={reduced} {...rest} />
    </Canvas>
  )
}
