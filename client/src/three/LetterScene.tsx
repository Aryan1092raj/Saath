import { useEffect, useMemo, useRef, type RefObject } from 'react'
import { Canvas, useFrame, useThree } from '@react-three/fiber'
import { BufferAttribute, BufferGeometry, CircleGeometry, Color, PlaneGeometry, type Group } from 'three'
import { onSceneCreated, type SceneProps } from './canvas'
import { AMBIENT_FPS, demandFrameloop, motionFps, useDemandLoop } from './demand'
import { LETTER_STOPS, letterShape, stepLetter, type LetterPose } from './depth'
import { makePaperMaterial, makeShellMaterial } from './depthShaders'
import { HALFTONE_FRAGMENT, PALETTES, pointsMaterial } from './shaders'
import { shade } from '../lib/theme'
import type { OrbitControl } from '../hooks/useOrbitControl'

export interface LetterSceneProps extends SceneProps {
  pose: LetterPose
  /** How much of the sheet is written, 0..1 (the recording's progress). */
  written: number
  control?: RefObject<OrbitControl>
}

// Envelope body and its four flaps, as a sheet laid flat (a diamond) when open.
const W = 2
const H = 1.36
const SIDE = W * 0.52
const BOTTOM = H * 0.66
const TOP = H * 0.72

function triangle(a: [number, number], b: [number, number], c: [number, number]): BufferGeometry {
  const g = new BufferGeometry()
  g.setAttribute('position', new BufferAttribute(new Float32Array([a[0], a[1], 0, b[0], b[1], 0, c[0], c[1], 0]), 3))
  // uv: spread over the triangle's own box, so the halftone and the shading read the same on every flap
  const xs = [a[0], b[0], c[0]]
  const ys = [a[1], b[1], c[1]]
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)]
  const uv = [a, b, c].flatMap(([x, y]) => [(x - x0) / (x1 - x0 || 1), (y - y0) / (y1 - y0 || 1)])
  g.setAttribute('uv', new BufferAttribute(new Float32Array(uv), 2))
  g.computeVertexNormals()
  return g
}

const TRAIL_VERTEX = /* glsl */ `
uniform float uFly;
uniform float uPixel;
uniform vec3 uA;
uniform vec3 uB;
attribute vec2 aSeed;
varying vec3 vColor;
varying float vAlpha;
void main() {
  // dots left behind along the flight path, the oldest furthest back
  float lag = aSeed.x * 0.55;
  float f = clamp(uFly - lag, 0.0, 1.0);
  vec3 p = vec3(f * 3.4, f * 1.7 + sin(aSeed.y * 6.28) * 0.12, f * 0.6);
  p += vec3(0.0, (aSeed.y - 0.5) * 0.35, 0.0) * f;
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  gl_PointSize = uPixel * (9.0 + 14.0 * aSeed.y) * (1.0 - aSeed.x * 0.6) / -mv.z * 4.0;
  gl_Position = projectionMatrix * mv;
  vColor = mix(uA, uB, aSeed.y);
  vAlpha = step(0.001, f) * (1.0 - smoothstep(0.55, 1.0, uFly)) * (1.0 - aSeed.x * 0.7);
}
`

function Letter({ pose, written, reduced, active, control }: Omit<LetterSceneProps, 'onLost' | 'dpr'>) {
  const root = useRef<Group>(null)
  const left = useRef<Group>(null)
  const right = useRef<Group>(null)
  const bottom = useRef<Group>(null)
  const top = useRef<Group>(null)
  const dpr = useThree((s) => s.viewport.dpr)

  const geo = useMemo(
    () => ({
      body: new PlaneGeometry(W, H),
      left: triangle([0, -H / 2], [0, H / 2], [-SIDE, 0]),
      right: triangle([0, H / 2], [0, -H / 2], [SIDE, 0]),
      bottom: triangle([W / 2, 0], [-W / 2, 0], [0, -BOTTOM]),
      top: triangle([-W / 2, 0], [W / 2, 0], [0, TOP]),
      seal: new CircleGeometry(0.17, 28),
      trail: (() => {
        const g = new BufferGeometry()
        const n = 36
        const seed = new Float32Array(n * 2)
        for (let i = 0; i < n; i++) seed.set([i / n, ((i * 7919) % 97) / 97], i * 2)
        g.setAttribute('position', new BufferAttribute(new Float32Array(n * 3), 3))
        g.setAttribute('aSeed', new BufferAttribute(seed, 2))
        return g
      })(),
    }),
    [],
  )
  const sheet = useMemo(() => makePaperMaterial(1), [])
  const flaps = useMemo(() => makePaperMaterial(0), [])
  const seal = useMemo(() => makeShellMaterial(shade('--you-deep', '#c94a0c'), PALETTES.you.a, PALETTES.you.rim), [])
  const trail = useMemo(
    () =>
      pointsMaterial(
        TRAIL_VERTEX,
        { uFly: { value: 0 }, uPixel: { value: 1 }, uA: { value: new Color(PALETTES.you.a) }, uB: { value: new Color(PALETTES.them.b) } },
        false,
        HALFTONE_FRAGMENT,
      ),
    [],
  )

  useEffect(
    () => () => {
      for (const g of Object.values(geo)) g.dispose()
      for (const m of [sheet, flaps, seal, trail]) m.dispose()
    },
    [geo, sheet, flaps, seal, trail],
  )

  const s = useRef({ p: LETTER_STOPS[pose], written: written, tilt: 0 })
  const live = useRef({ pose, written })
  live.current = { pose, written }

  // Render only while the letter is moving (or being dragged); a resting letter costs nothing.
  const kick = useDemandLoop(
    active,
    () => {
      if (reduced) return 0
      const st = s.current
      const c = control?.current
      const moving = Math.abs(st.p - LETTER_STOPS[live.current.pose]) > 1e-3 || Math.abs(st.written - live.current.written) > 1e-3
      if (moving) return motionFps()
      return c?.pointer.inside || c?.orbit.dragging ? AMBIENT_FPS : 0
    },
    control,
  )
  useEffect(() => kick.current(), [pose, written, kick])

  useFrame((_, delta) => {
    const st = s.current
    const dt = Math.min(delta, 0.1)
    st.p = stepLetter(st.p, pose, dt, reduced)
    st.written = reduced ? written : st.written + (written - st.written) * Math.min(1, dt * 6)
    const { fold, flap, fly } = letterShape(st.p)

    if (left.current) left.current.rotation.y = fold * Math.PI * 0.995
    if (right.current) right.current.rotation.y = -fold * Math.PI * 0.995
    if (bottom.current) bottom.current.rotation.x = -fold * Math.PI * 0.993
    if (top.current) top.current.rotation.x = flap * Math.PI * 0.99

    for (const m of [sheet, flaps]) m.uniforms.uPixel.value = dpr
    sheet.uniforms.uWritten.value = st.written
    sheet.uniforms.uLines.value = 1 - fold
    seal.uniforms.uPixel.value = dpr
    trail.uniforms.uFly.value = fly
    trail.uniforms.uPixel.value = dpr

    const g = root.current
    if (g) {
      const c = control?.current
      // open sheets sit back so the whole diamond fits; sealed envelopes come forward
      const scale = (0.92 + 0.42 * fold) * (1 - 0.55 * fly)
      g.scale.setScalar(scale)
      g.position.set(fly * 3.4, fly * 1.7, fly * 0.6)
      g.rotation.set((c?.orbit.pitch ?? 0) - 0.12 * fold, (c?.orbit.yaw ?? 0) + fly * 0.5, -0.06 * fold - fly * 0.5)
      g.visible = fly < 0.999
    }
  })

  const e = 0.004
  return (
    <>
      <group ref={root}>
        <mesh geometry={geo.body} material={sheet} />
        <group ref={left} position={[-W / 2, 0, e]}>
          <mesh geometry={geo.left} material={flaps} />
        </group>
        <group ref={right} position={[W / 2, 0, e * 2]}>
          <mesh geometry={geo.right} material={flaps} />
        </group>
        <group ref={bottom} position={[0, -H / 2, e * 3]}>
          <mesh geometry={geo.bottom} material={flaps} />
        </group>
        <group ref={top} position={[0, H / 2, e * 4]}>
          <mesh geometry={geo.top} material={flaps} />
          {/* the wax seal sits on the flap's outside, so it only shows once the flap is closed */}
          <mesh geometry={geo.seal} material={seal} position={[0, TOP * 0.74, -0.012]} rotation={[0, Math.PI, 0]} />
        </group>
      </group>
      <points geometry={geo.trail} material={trail} frustumCulled={false} />
    </>
  )
}

export default function LetterScene({ active, reduced, onLost, dpr = [1, 2], ...rest }: LetterSceneProps) {
  return (
    <Canvas
      className="letter-canvas"
      dpr={dpr}
      flat
      frameloop={demandFrameloop(active)}
      camera={{ position: [0, 0, 6], fov: 35 }}
      gl={{ alpha: true, antialias: true }}
      style={{ pointerEvents: 'none' }}
      aria-hidden="true"
      onCreated={onSceneCreated(onLost)}
    >
      <Letter active={active} reduced={reduced} {...rest} />
    </Canvas>
  )
}
