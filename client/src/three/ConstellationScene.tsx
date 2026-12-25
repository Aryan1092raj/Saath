import { useEffect, useMemo, useRef, type RefObject } from 'react'
import { Canvas, useFrame, useThree, type ThreeEvent } from '@react-three/fiber'
import {
  BufferAttribute,
  BufferGeometry,
  Color,
  IcosahedronGeometry,
  MeshBasicMaterial,
  RingGeometry,
  SphereGeometry,
  Vector3,
  type Group,
  type Mesh,
} from 'three'
import { frameloopFor, onSceneCreated, type SceneProps } from './canvas'
import { MAX_ORBITERS, RING_RADIUS, constellationLayout, orbitPoint, type Slot } from './constellation'
import { HALFTONE_FRAGMENT, PALETTES, makeHaloMaterial, makeOrbMaterial, pointsMaterial } from './shaders'
import { pulseStrength } from './interaction'
import type { OrbitControl } from '../hooks/useOrbitControl'

export interface ConstellationSceneProps extends SceneProps {
  /** Family members to draw around you (capped at MAX_ORBITERS). */
  count: number
  /** Index of the member to light up, or -1. */
  highlight: number
  /** Per member index: true when they have open care notes (a gentle amber ring pulses around them). */
  care?: boolean[]
  onHover?: (index: number | null) => void
  onPick?: (index: number) => void
  /** Drag spin and tap pulses from the wrapper (read every frame). */
  control?: RefObject<OrbitControl>
  /** Gets --tip-left / --tip-top (px): where the lit member is, for its tooltip. */
  stage?: RefObject<HTMLElement | null>
}

const DOTS_PER_THREAD = 16
/** Warm amber for the care ring: a reminder, never an alarm red. */
const CARE_RING = '#ffb648'

/**
 * A soft ring that faces the camera and breathes outward, slowly, around a
 * member with open care notes. Still and dim with reduced motion.
 */
function CareRing({ reduced, clock, phase }: { reduced: boolean; clock: { current: number }; phase: number }) {
  const ring = useRef<Mesh>(null)
  const geo = useMemo(() => new RingGeometry(0.31, 0.345, 48), [])
  const mat = useMemo(
    () => new MeshBasicMaterial({ color: new Color(CARE_RING), transparent: true, opacity: 0.5, depthWrite: false }),
    [],
  )
  useEffect(
    () => () => {
      geo.dispose()
      mat.dispose()
    },
    [geo, mat],
  )
  useFrame(({ camera }) => {
    const r = ring.current
    if (!r) return
    r.quaternion.copy(camera.quaternion)
    if (reduced) {
      r.scale.setScalar(1.05)
      mat.opacity = 0.45
      return
    }
    // One gentle swell every ~2.6 s: grows a little and fades as it goes.
    const k = (((clock.current + phase) / 2.6) % 1 + 1) % 1
    r.scale.setScalar(1 + k * 0.45)
    mat.opacity = 0.6 * (1 - k) * (1 - k) + 0.08
  })
  return <mesh ref={ring} geometry={geo} material={mat} renderOrder={2} />
}

/**
 * Halftone threads from you to each member. Each dot knows its thread and how
 * far along it sits; the shader looks up the member's current position, so
 * the threads follow the orbits without touching the geometry. A small pulse
 * runs outward along every thread, like a call going out.
 */
const THREAD_VERTEX = /* glsl */ `
uniform float uTime;
uniform float uPixel;
uniform float uHi;
uniform vec3 uEnds[${MAX_ORBITERS}];
uniform vec3 uA;
uniform vec3 uB;
attribute vec2 aThread;
varying vec3 vColor;
varying float vAlpha;
void main() {
  int idx = int(aThread.x + 0.5);
  float t = aThread.y;
  vec3 p = uEnds[idx] * t;
  float hi = 1.0 - step(0.5, abs(uHi - aThread.x));
  float anyHi = step(-0.5, uHi);
  float body = 0.35 + 0.65 * sin(t * 3.14159);
  float pulse = smoothstep(0.82, 1.0, sin(t * 9.0 - uTime * 2.4 + aThread.x * 1.7));
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  gl_PointSize = uPixel * (16.0 + 10.0 * pulse + 9.0 * hi) * body / -mv.z;
  gl_Position = projectionMatrix * mv;
  vColor = mix(uA, uB, t);
  vAlpha = mix(0.8, mix(0.35, 1.0, hi), anyHi) * smoothstep(0.02, 0.18, t);
}
`

/** With nobody to call yet, an empty orbit of dots turns slowly around you. */
const RING_VERTEX = /* glsl */ `
uniform float uTime;
uniform float uPixel;
uniform float uRadius;
uniform float uTilt;
uniform vec3 uA;
uniform vec3 uB;
attribute float aAngle;
varying vec3 vColor;
varying float vAlpha;
void main() {
  float a = aAngle + uTime * 0.12;
  float z = sin(a) * uRadius;
  vec3 p = vec3(cos(a) * uRadius, -z * sin(uTilt), z * cos(uTilt));
  float wave = 0.6 + 0.4 * sin(aAngle * 3.0 - uTime * 1.2);
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  gl_PointSize = uPixel * 14.0 * wave / -mv.z;
  gl_Position = projectionMatrix * mv;
  vColor = mix(uA, uB, 0.5 + 0.5 * sin(aAngle));
  vAlpha = 0.55;
}
`

function threadGeometry(n: number): BufferGeometry {
  const g = new BufferGeometry()
  const total = Math.max(1, n) * DOTS_PER_THREAD
  const data = new Float32Array(total * 2)
  for (let m = 0; m < n; m++)
    for (let d = 0; d < DOTS_PER_THREAD; d++) data.set([m, (d + 1) / (DOTS_PER_THREAD + 1)], (m * DOTS_PER_THREAD + d) * 2)
  g.setAttribute('position', new BufferAttribute(new Float32Array(total * 3), 3))
  g.setAttribute('aThread', new BufferAttribute(data, 2))
  g.setDrawRange(0, n * DOTS_PER_THREAD)
  return g
}

function ringGeometry(n: number): BufferGeometry {
  const g = new BufferGeometry()
  const ang = new Float32Array(n)
  for (let i = 0; i < n; i++) ang[i] = (i / n) * Math.PI * 2
  g.setAttribute('position', new BufferAttribute(new Float32Array(n * 3), 3))
  g.setAttribute('aAngle', new BufferAttribute(ang, 1))
  return g
}

function Member({
  slot,
  highlighted,
  care = false,
  reduced,
  clock,
  onHover,
  onPick,
  control,
}: {
  slot: Slot
  highlighted: boolean
  care?: boolean
  reduced: boolean
  clock: { current: number }
  onHover?: (index: number | null) => void
  onPick?: (index: number) => void
  control?: RefObject<OrbitControl>
}) {
  const group = useRef<Group>(null)
  const geo = useMemo(() => new IcosahedronGeometry(0.2, 12), [])
  const haloGeo = useMemo(() => new IcosahedronGeometry(0.28, 6), [])
  const hitGeo = useMemo(() => new SphereGeometry(0.36, 10, 8), [])
  const hitMat = useMemo(() => new MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false }), [])
  const mat = useMemo(() => {
    const m = makeOrbMaterial()
    m.uniforms.uColorA.value.set(PALETTES.them.a)
    m.uniforms.uColorB.value.set(PALETTES.them.b)
    m.uniforms.uRim.value.set(PALETTES.them.rim)
    m.uniforms.uAmp.value = 0.06
    return m
  }, [])
  const halo = useMemo(() => makeHaloMaterial(new Color(PALETTES.them.b)), [])
  const scale = useRef(1)
  useEffect(
    () => () => {
      for (const d of [geo, haloGeo, hitGeo, hitMat, mat, halo]) d.dispose()
    },
    [geo, haloGeo, hitGeo, hitMat, mat, halo],
  )
  useFrame((_, dt) => {
    const t = clock.current
    const g = group.current
    if (!g) return
    const c = control?.current
    const [x, y, z] = orbitPoint(slot, t, c?.orbit.yaw ?? 0)
    g.position.set(x, y, z)
    const target = highlighted ? 1.4 : 1
    scale.current += (target - scale.current) * (reduced ? 1 : Math.min(1, dt * 10))
    // A tap gives the picked member a short bounce.
    const mine = c?.pulses.findLast?.((p) => p.id === String(slot.index))
    const kick = mine && !reduced ? pulseStrength(performance.now() / 1000 - mine.at) : 0
    g.scale.setScalar(scale.current + kick * 0.45)
    mat.uniforms.uTime.value = t + slot.index * 2.3
    mat.uniforms.uLevel.value = highlighted ? 0.7 : 0.12
    halo.uniforms.uStrength.value = highlighted ? 2.8 : 1.4
  })
  const over = (e: ThreeEvent<PointerEvent>) => {
    e.stopPropagation()
    onHover?.(slot.index)
  }
  return (
    <group ref={group}>
      <mesh geometry={haloGeo} material={halo} />
      <mesh geometry={geo} material={mat} />
      {care && <CareRing reduced={reduced} clock={clock} phase={slot.index * 0.7} />}
      {(onHover || onPick) && (
        <mesh
          geometry={hitGeo}
          material={hitMat}
          onPointerOver={over}
          onPointerOut={() => onHover?.(null)}
          onClick={(e) => {
            e.stopPropagation()
            // The click that ends a drag is not a tap on a member.
            if (control?.current?.dragged || e.delta > 6) return
            onPick?.(slot.index)
          }}
        />
      )}
    </group>
  )
}

function Constellation({
  count,
  care,
  highlight,
  reduced,
  onHover,
  onPick,
  control,
  stage,
}: Omit<ConstellationSceneProps, 'active' | 'dpr' | 'onLost'>) {
  const dpr = useThree((s) => s.viewport.dpr)
  const size = useThree((s) => s.size)
  const tip = useMemo(() => ({ v: new Vector3(), x: NaN, y: NaN }), [])
  const invalidate = useThree((s) => s.invalidate)
  const gl = useThree((s) => s.gl)
  const layout = useMemo(() => constellationLayout(count), [count])
  const n = layout.slots.length
  const clock = useRef(reduced ? 2 : 0)
  const you = useRef<Group>(null)

  const youGeo = useMemo(() => new IcosahedronGeometry(0.5, 28), [])
  const youHaloGeo = useMemo(() => new IcosahedronGeometry(0.66, 8), [])
  const youMat = useMemo(() => {
    const m = makeOrbMaterial()
    m.uniforms.uColorA.value.set(PALETTES.you.a)
    m.uniforms.uColorB.value.set(PALETTES.you.b)
    m.uniforms.uRim.value.set(PALETTES.you.rim)
    m.uniforms.uAmp.value = 0.09
    return m
  }, [])
  const youHalo = useMemo(() => makeHaloMaterial(new Color(PALETTES.you.b)), [])

  const ends = useMemo(() => Array.from({ length: MAX_ORBITERS }, () => new Vector3()), [])
  const threadGeo = useMemo(() => threadGeometry(n), [n])
  const threadMat = useMemo(
    () =>
      pointsMaterial(
        THREAD_VERTEX,
        {
          uTime: { value: 0 },
          uPixel: { value: 1 },
          uHi: { value: -1 },
          uEnds: { value: ends },
          uA: { value: new Color(PALETTES.you.a) },
          uB: { value: new Color(PALETTES.them.b) },
        },
        false,
        HALFTONE_FRAGMENT,
      ),
    [ends],
  )
  const ringGeo = useMemo(() => ringGeometry(54), [])
  const ringMat = useMemo(
    () =>
      pointsMaterial(
        RING_VERTEX,
        {
          uTime: { value: 0 },
          uPixel: { value: 1 },
          uRadius: { value: RING_RADIUS[0] },
          uTilt: { value: 0.42 },
          uA: { value: new Color(PALETTES.you.b) },
          uB: { value: new Color(PALETTES.them.b) },
        },
        false,
        HALFTONE_FRAGMENT,
      ),
    [],
  )

  useEffect(
    () => () => {
      for (const d of [youGeo, youHaloGeo, youMat, youHalo, ringGeo, ringMat, threadMat]) d.dispose()
    },
    [youGeo, youHaloGeo, youMat, youHalo, ringGeo, ringMat, threadMat],
  )
  useEffect(() => () => threadGeo.dispose(), [threadGeo])

  // Still frames (reduced motion) render on demand, so redraw when the highlight moves.
  const careKey = care?.map((c) => (c ? 1 : 0)).join('') ?? ''
  useEffect(() => {
    invalidate()
  }, [highlight, count, careKey, invalidate])

  // Lets the wrapper ask for a frame after a drag or key press in reduced motion.
  useEffect(() => {
    const c = control?.current
    if (!c) return
    c.invalidate = invalidate
    return () => {
      if (c.invalidate === invalidate) c.invalidate = null
    }
  }, [control, invalidate])

  // A pointer over a member shows it can be tapped.
  useEffect(() => {
    gl.domElement.style.cursor = highlight >= 0 && onPick ? 'pointer' : ''
  }, [gl, highlight, onPick])

  useFrame(({ camera }, dt) => {
    if (!reduced) clock.current += Math.min(dt, 0.1)
    const t = clock.current
    const spin = control?.current?.orbit.yaw ?? 0
    for (const s of layout.slots) {
      const [x, y, z] = orbitPoint(s, t, spin)
      ends[s.index].set(x, y, z)
    }
    threadMat.uniforms.uTime.value = t
    threadMat.uniforms.uPixel.value = dpr
    threadMat.uniforms.uHi.value = highlight
    ringMat.uniforms.uTime.value = t
    ringMat.uniforms.uPixel.value = dpr

    // Alone, your orb breathes a little deeper, waiting for someone to call.
    const pulse = reduced ? 0 : Math.sin(t * (n === 0 ? 1.6 : 0.9)) * (n === 0 ? 0.05 : 0.025)
    youMat.uniforms.uTime.value = t
    youMat.uniforms.uLevel.value = n === 0 ? 0.25 + pulse * 3 : 0.18
    youHalo.uniforms.uStrength.value = 1.5 + pulse * 6
    you.current?.scale.setScalar(1 + pulse)

    if (!reduced) {
      camera.position.set(Math.sin(t * 0.13) * 0.45, 0.55 + Math.sin(t * 0.09) * 0.15, 5.3)
      camera.lookAt(0, 0, 0)
    }

    // Keep the lit member's tooltip next to its orb.
    const el = stage?.current
    if (el && highlight >= 0 && highlight < n) {
      camera.updateMatrixWorld()
      const v = tip.v.copy(ends[highlight]).project(camera)
      const x = ((v.x + 1) / 2) * size.width
      const y = ((1 - v.y) / 2) * size.height
      if (Math.abs(x - tip.x) > 0.5 || Math.abs(y - tip.y) > 0.5) {
        tip.x = x
        tip.y = y
        el.style.setProperty('--tip-left', `${x.toFixed(1)}px`)
        el.style.setProperty('--tip-top', `${y.toFixed(1)}px`)
      }
    }
  })

  return (
    <>
      <group ref={you}>
        <mesh geometry={youHaloGeo} material={youHalo} />
        <mesh geometry={youGeo} material={youMat} />
      </group>
      {n > 0 ? (
        <points geometry={threadGeo} material={threadMat} frustumCulled={false} />
      ) : (
        <points geometry={ringGeo} material={ringMat} frustumCulled={false} />
      )}
      {layout.slots.map((s) => (
        <Member
          key={`${n}-${s.index}`}
          slot={s}
          highlighted={s.index === highlight}
          care={care?.[s.index] ?? false}
          reduced={reduced}
          clock={clock}
          onHover={onHover}
          onPick={onPick}
          control={control}
        />
      ))}
    </>
  )
}

export default function ConstellationScene({ active, reduced, onLost, dpr = [1, 2], ...rest }: ConstellationSceneProps) {
  const interactive = !!(rest.onHover || rest.onPick || rest.control)
  return (
    <Canvas
      className="constellation-canvas"
      dpr={dpr}
      flat
      frameloop={frameloopFor(active, reduced)}
      camera={{ position: [0, 0.55, 5.3], fov: 36 }}
      gl={{ alpha: true, antialias: true }}
      style={{ pointerEvents: interactive ? 'auto' : 'none', touchAction: 'pan-y' }}
      aria-hidden="true"
      onPointerMissed={() => rest.onHover?.(null)}
      onCreated={onSceneCreated(onLost, ({ camera }) => camera.lookAt(0, 0, 0))}
    >
      <Constellation reduced={reduced} {...rest} />
    </Canvas>
  )
}

