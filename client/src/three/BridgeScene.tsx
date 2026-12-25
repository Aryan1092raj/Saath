import { useEffect, useMemo, useRef, type RefObject } from 'react'
import { Canvas, useFrame, useThree } from '@react-three/fiber'
import { BufferAttribute, BufferGeometry, Color, IcosahedronGeometry, Vector3, type Group, type PerspectiveCamera } from 'three'
import { frameloopFor, onSceneCreated, type SceneProps } from './canvas'
import { HALFTONE_FRAGMENT, PALETTES, makeHaloMaterial, makeOrbMaterial, pointsMaterial } from './shaders'
import { RIBBON_VERTEX } from './ribbonShader'
import { WAVE_SECONDS, pulseStrength, wavePosition } from './interaction'
import type { OrbitControl } from '../hooks/useOrbitControl'

export interface BridgeSceneProps extends SceneProps {
  /** 'orbs': two orbs joined by the ribbon. 'band': a long flat ribbon alone, for page headers. */
  variant?: 'orbs' | 'band'
  /** 0..1: dots up to here are lit, the rest dimmed (the guide uses it for its steps). */
  progress?: number
  /** Drag, hover and tap state from the wrapper (read every frame). */
  control?: RefObject<OrbitControl>
  /** Gets --hit-you-x/y, --hit-them-x/y and --hit-size (px): where the orbs are drawn, for the hit buttons. */
  stage?: RefObject<HTMLElement | null>
}

const FROM = new Vector3(-1.55, 0, 0)
const TO = new Vector3(1.55, 0, 0)

/** Ribbon shape per variant: ends, bend, width, dot size and grid. */
const SHAPES = {
  orbs: { from: FROM, to: TO, ctrl: new Vector3(0, 1.35, 0), width: 0.3, size: 34, cols: 46, rows: 9 },
  band: {
    from: new Vector3(-2.7, -0.05, 0),
    to: new Vector3(2.7, -0.05, 0),
    ctrl: new Vector3(0, 0.38, 0),
    width: 0.26,
    size: 30,
    cols: 64,
    rows: 7,
  },
} as const

const ORB_R = 0.42
const nowS = () => performance.now() / 1000

function ribbonGrid(cols: number, rows: number): BufferGeometry {
  const g = new BufferGeometry()
  const n = cols * rows
  const grid = new Float32Array(n * 2)
  for (let c = 0; c < cols; c++)
    for (let r = 0; r < rows; r++) grid.set([c / (cols - 1), (r / (rows - 1)) * 2 - 1], (c * rows + r) * 2)
  g.setAttribute('position', new BufferAttribute(new Float32Array(n * 3), 3))
  g.setAttribute('aGrid', new BufferAttribute(grid, 2))
  return g
}

/** The newest pulse, if any: which end it came from and how old it is. */
function lastPulse(control?: RefObject<OrbitControl>): { id: string; age: number } | null {
  const list = control?.current?.pulses
  if (!list || list.length === 0) return null
  const p = list[list.length - 1]
  return { id: p.id, age: nowS() - p.at }
}

function SmallOrb({
  x,
  palette,
  phase,
  reduced,
  control,
}: {
  x: number
  palette: 'you' | 'them'
  phase: number
  reduced: boolean
  control?: RefObject<OrbitControl>
}) {
  const ref = useRef<Group>(null)
  const geo = useMemo(() => new IcosahedronGeometry(ORB_R, 24), [])
  const haloGeo = useMemo(() => new IcosahedronGeometry(0.56, 8), [])
  const mat = useMemo(() => {
    const m = makeOrbMaterial()
    m.uniforms.uColorA.value.set(PALETTES[palette].a)
    m.uniforms.uColorB.value.set(PALETTES[palette].b)
    m.uniforms.uRim.value.set(PALETTES[palette].rim)
    m.uniforms.uAmp.value = 0.07
    return m
  }, [palette])
  const halo = useMemo(() => makeHaloMaterial(new Color(PALETTES[palette].b)), [palette])
  const hover = useRef(0)
  useEffect(
    () => () => {
      geo.dispose()
      haloGeo.dispose()
      mat.dispose()
      halo.dispose()
    },
    [geo, haloGeo, mat, halo],
  )
  useFrame(({ clock }, dt) => {
    const t = reduced ? 1.3 : clock.elapsedTime
    // The two orbs take turns, like a conversation.
    const talk = reduced ? 0.2 : Math.pow(Math.max(0, Math.sin(t * 0.7 + phase)), 3) * 0.7
    const c = control?.current
    const hot = c?.hover === palette ? 1 : 0
    hover.current = reduced ? hot : hover.current + (hot - hover.current) * Math.min(1, dt * 9)
    // Its own tap kicks it; the other orb answers when the wave arrives.
    const p = lastPulse(control)
    let kick = 0
    if (p) {
      if (reduced) kick = p.id === palette ? 0.6 : 0
      else kick = p.id === palette ? pulseStrength(p.age) : pulseStrength(p.age - WAVE_SECONDS * 0.92) * 0.7
    }
    mat.uniforms.uTime.value = t + phase * 3
    mat.uniforms.uLevel.value = talk + hover.current * 0.35 + kick * 0.8
    halo.uniforms.uStrength.value = 1.3 + talk * 1.6 + hover.current * 1.1 + kick * 2
    const g = ref.current
    if (g) {
      g.scale.setScalar(1 + talk * 0.14 + hover.current * 0.12 + kick * 0.22)
      g.position.y = reduced ? 0 : Math.sin(t * 0.6 + phase) * 0.06
    }
  })
  return (
    <group ref={ref} position={[x, 0, 0]}>
      <mesh geometry={haloGeo} material={halo} />
      <mesh geometry={geo} material={mat} />
    </group>
  )
}

function Bridge({
  reduced,
  variant,
  progress,
  control,
  stage,
}: {
  reduced: boolean
  variant: 'orbs' | 'band'
  progress: number
  control?: RefObject<OrbitControl>
  stage?: RefObject<HTMLElement | null>
}) {
  const dpr = useThree((s) => s.viewport.dpr)
  const invalidate = useThree((s) => s.invalidate)
  const size = useThree((s) => s.size)
  const shape = SHAPES[variant]
  const root = useRef<Group>(null)
  const geo = useMemo(() => ribbonGrid(shape.cols, shape.rows), [shape])
  // Fully lit means a little past the end, so the last dots are not dimmed by the edge of the ramp.
  const goal = variant === 'orbs' || progress >= 1 ? 1.2 : progress
  const lit = useRef(goal)
  const pointerOn = useRef(0)
  const scratch = useMemo(() => ({ v: new Vector3(), last: [NaN, NaN, NaN, NaN, NaN] }), [])
  const mat = useMemo(
    () =>
      pointsMaterial(
        RIBBON_VERTEX,
        {
          uTime: { value: 0 },
          uPixel: { value: 1 },
          uSize: { value: shape.size },
          uWidth: { value: shape.width },
          uProgress: { value: goal },
          uA: { value: new Color(PALETTES.you.a) },
          uB: { value: new Color(PALETTES.them.b) },
          uFrom: { value: shape.from },
          uTo: { value: shape.to },
          uCtrl: { value: shape.ctrl },
          uPointer: { value: [0, 0] },
          uPointerOn: { value: 0 },
          uAspect: { value: 1 },
          uWave: { value: -1 },
          uWaveAmp: { value: 0 },
        },
        false,
        HALFTONE_FRAGMENT,
      ),
    // progress is eased in useFrame, not baked in
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [shape],
  )
  // Still frames render on demand, so redraw when the lit part changes.
  useEffect(() => {
    invalidate()
  }, [goal, invalidate])
  // The wrapper asks for a frame through this when something changes in reduced motion.
  useEffect(() => {
    const c = control?.current
    if (!c) return
    c.invalidate = invalidate
    return () => {
      if (c.invalidate === invalidate) c.invalidate = null
    }
  }, [control, invalidate])
  useEffect(
    () => () => {
      geo.dispose()
      mat.dispose()
    },
    [geo, mat],
  )

  /** Tells the page where the two orbs are on screen, so the buttons over them line up. */
  const placeHits = (camera: PerspectiveCamera) => {
    const el = stage?.current
    const g = root.current
    if (!el || !g || variant !== 'orbs') return
    g.updateMatrixWorld()
    const out: number[] = []
    let r = 0
    for (const end of [FROM, TO]) {
      const v = scratch.v.copy(end).applyMatrix4(g.matrixWorld)
      const dist = v.distanceTo(camera.position)
      v.project(camera)
      out.push(((v.x + 1) / 2) * size.width, ((1 - v.y) / 2) * size.height)
      r = Math.max(r, (0.56 / (dist * Math.tan((camera.fov * Math.PI) / 360))) * (size.height / 2))
    }
    out.push(r * 2)
    const names = ['--hit-you-x', '--hit-you-y', '--hit-them-x', '--hit-them-y', '--hit-size']
    out.forEach((val, i) => {
      if (Math.abs(val - scratch.last[i]) < 0.5) return
      scratch.last[i] = val
      el.style.setProperty(names[i], `${val.toFixed(1)}px`)
    })
    el.dataset.hits = 'on'
  }

  useFrame(({ clock, camera }, dt) => {
    const t = reduced ? 4 : clock.elapsedTime
    const c = control?.current
    lit.current = reduced ? goal : lit.current + (goal - lit.current) * Math.min(1, dt * 5)
    const u = mat.uniforms
    u.uTime.value = t
    u.uPixel.value = dpr
    u.uProgress.value = lit.current
    u.uAspect.value = size.height > 0 ? size.width / size.height : 1

    // Dots near the cursor light up; they fade out when it leaves.
    const want = c?.pointer.inside ? 1 : 0
    pointerOn.current = reduced ? want : pointerOn.current + (want - pointerOn.current) * Math.min(1, dt * 6)
    if (c) (u.uPointer.value as number[]).splice(0, 2, c.pointer.x, c.pointer.y)
    u.uPointerOn.value = pointerOn.current

    // A tap on an orb sends a wave along the ribbon to the other one.
    const p = lastPulse(control)
    const head = p && !reduced ? wavePosition(p.age, p.id === 'them' ? 'them' : 'you') : null
    u.uWave.value = head ?? -1
    u.uWaveAmp.value = head === null || !p ? 0 : Math.min(1, Math.max(0, 1 - (p.age - WAVE_SECONDS) / (WAVE_SECONDS * 0.25)))

    const g = root.current
    if (g && c) {
      g.rotation.y = c.orbit.yaw
      g.rotation.x = c.orbit.pitch
    }
    if (!reduced) {
      if (variant === 'band') {
        camera.position.set(Math.sin(t * 0.13) * 0.35, 0.15 + Math.sin(t * 0.09) * 0.08, 4.4)
        camera.lookAt(0, 0.1, 0)
      } else {
        camera.position.set(Math.sin(t * 0.11) * 0.5, 0.4 + Math.sin(t * 0.07) * 0.18, 5.4)
        camera.lookAt(0, 0.32, 0)
      }
    }
    placeHits(camera as PerspectiveCamera)
  })
  return (
    <group ref={root}>
      <points geometry={geo} material={mat} frustumCulled={false} />
      {variant === 'orbs' && (
        <>
          <SmallOrb x={FROM.x} palette="you" phase={0} reduced={reduced} control={control} />
          <SmallOrb x={TO.x} palette="them" phase={Math.PI} reduced={reduced} control={control} />
        </>
      )}
    </group>
  )
}

export default function BridgeScene({
  reduced,
  active,
  onLost,
  dpr = [1, 2],
  variant = 'orbs',
  progress = 1,
  control,
  stage,
}: BridgeSceneProps) {
  const band = variant === 'band'
  return (
    <Canvas
      className="bridge-canvas"
      dpr={dpr}
      flat
      frameloop={frameloopFor(active, reduced)}
      camera={{ position: band ? [0, 0.15, 4.4] : [0, 0.4, 5.4], fov: band ? 30 : 34 }}
      gl={{ alpha: true, antialias: true }}
      // The wrapper owns every pointer event; the canvas only draws.
      style={{ pointerEvents: 'none' }}
      aria-hidden="true"
      onCreated={onSceneCreated(onLost, ({ camera }) => camera.lookAt(0, band ? 0.1 : 0.32, 0))}
    >
      <Bridge reduced={reduced} variant={variant} progress={progress} control={control} stage={stage} />
    </Canvas>
  )
}
