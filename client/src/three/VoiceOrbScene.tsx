import { useEffect, useMemo, useRef, type RefObject } from 'react'
import { Canvas, useFrame, useThree } from '@react-three/fiber'
import { BufferAttribute, BufferGeometry, Color, IcosahedronGeometry, type Group } from 'three'
import { frameloopFor, onSceneCreated, type SceneProps } from './canvas'
import { HALFTONE_FRAGMENT, PALETTES, makeHaloMaterial, makeOrbMaterial, pointsMaterial } from './shaders'
import { SPEAKER_MODES, type OrbMode } from './types'
import { pulseStrength } from './interaction'
import type { OrbitControl } from '../hooks/useOrbitControl'

export interface OrbSceneProps extends SceneProps {
  mode: OrbMode
  getLevel?: () => number
  detail?: number
  /** Hover, drag spin and tap pulses from the wrapper (read every frame). */
  control?: RefObject<OrbitControl>
  /** Halftone rings ripple out while the other person speaks (the call room). */
  rings?: boolean
}

/** Three rings of dots that ripple outward, louder speech pushing them wavier and brighter. */
const RING_VERTEX = /* glsl */ `
uniform float uTime;
uniform float uThem;
uniform float uLevel;
uniform float uPixel;
uniform vec3 uColor;
attribute vec4 aSeed;
varying vec3 vColor;
varying float vAlpha;
void main() {
  float k = fract(uTime * 0.5 + aSeed.x / 3.0);
  float a = aSeed.y * 6.2831853;
  float wave = sin(a * 7.0 + uTime * 3.0 + aSeed.x * 2.0) * uLevel * 0.08 * (1.0 - k);
  float r = 1.32 + k * 0.42 + wave;
  vec4 mv = modelViewMatrix * vec4(cos(a) * r, sin(a) * r, 0.0, 1.0);
  gl_PointSize = uPixel * (7.0 + 6.0 * uLevel) * (1.0 - k * 0.5) * (5.0 / -mv.z);
  gl_Position = projectionMatrix * mv;
  vColor = uColor;
  vAlpha = uThem * (1.0 - k) * smoothstep(0.0, 0.18, k) * (0.4 + 0.6 * uLevel);
}
`

function ringSeeds(): BufferGeometry {
  const n = 3 * 72
  const g = new BufferGeometry()
  const seed = new Float32Array(n * 4)
  for (let i = 0; i < n; i++) seed.set([Math.floor(i / 72), (i % 72) / 72, 0, 0], i * 4)
  g.setAttribute('position', new BufferAttribute(new Float32Array(n * 3), 3))
  g.setAttribute('aSeed', new BufferAttribute(seed, 4))
  return g
}

function Rings({ mode, reduced, level }: { mode: OrbMode; reduced: boolean; level: RefObject<number> }) {
  const dpr = useThree((s) => s.viewport.dpr)
  const geo = useMemo(() => ringSeeds(), [])
  const tint = useMemo(() => new Color(), [])
  const mat = useMemo(
    () =>
      pointsMaterial(
        RING_VERTEX,
        { uTime: { value: 0 }, uThem: { value: 0 }, uLevel: { value: 0 }, uPixel: { value: 1 }, uColor: { value: new Color(PALETTES.them.b) } },
        false,
        HALFTONE_FRAGMENT,
      ),
    [],
  )
  useEffect(
    () => () => {
      geo.dispose()
      mat.dispose()
    },
    [geo, mat],
  )
  useFrame((_, delta) => {
    const u = mat.uniforms
    const want = SPEAKER_MODES.includes(mode) ? 1 : 0
    // The rings take the colour of whoever is speaking.
    if (want) u.uColor.value.lerp(tint.set(PALETTES[mode].b), reduced ? 1 : 1 - Math.exp(-Math.min(delta, 0.05) * 6))
    const dt = Math.min(delta, 0.05)
    u.uThem.value += (want - u.uThem.value) * (reduced ? 1 : 1 - Math.exp(-dt * 5))
    if (!reduced && u.uThem.value > 0.001) u.uTime.value += dt
    else if (reduced) u.uTime.value = 0.35
    u.uLevel.value = level.current ?? 0
    u.uPixel.value = dpr
  })
  return <points geometry={geo} material={mat} frustumCulled={false} />
}

const SWIRL_VERTEX = /* glsl */ `
uniform float uTime;
uniform float uSwirl;
uniform float uSize;
uniform float uPixel;
uniform float uOpacity;
uniform vec3 uColorA;
uniform vec3 uColorB;
attribute vec4 aSeed;
varying vec3 vColor;
varying float vAlpha;
void main() {
  float ang = aSeed.y + uTime * aSeed.z * (0.22 + uSwirl * 1.5);
  float h = aSeed.w;
  float rr = aSeed.x * (1.0 + 0.1 * sin(uTime * 1.3 + aSeed.y * 5.0)) * (1.0 - 0.2 * uSwirl * (1.0 - abs(h)));
  float y = h * (0.85 - 0.35 * uSwirl) + sin(uTime * 0.8 + aSeed.y * 3.0) * 0.07;
  vec3 p = vec3(cos(ang) * rr, y, sin(ang) * rr);
  float c = 0.94; float s = 0.34;
  p = vec3(p.x, p.y * c - p.z * s, p.y * s + p.z * c);
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  gl_PointSize = uSize * uPixel * (1.0 / -mv.z) * (0.55 + fract(aSeed.y * 7.31));
  gl_Position = projectionMatrix * mv;
  vColor = mix(uColorA, uColorB, fract(aSeed.y * 3.17));
  vAlpha = uOpacity * (0.4 + 0.6 * fract(aSeed.z * 13.1));
}
`

function seeds(count: number): BufferGeometry {
  const g = new BufferGeometry()
  const pos = new Float32Array(count * 3)
  const seed = new Float32Array(count * 4)
  for (let i = 0; i < count; i++) {
    const h = (Math.random() * 2 - 1) * Math.random()
    seed.set([1.15 + Math.random() * 0.35, Math.random() * Math.PI * 2, (0.3 + Math.random() * 0.7) * (Math.random() < 0.15 ? -1 : 1), h], i * 4)
  }
  g.setAttribute('position', new BufferAttribute(pos, 3))
  g.setAttribute('aSeed', new BufferAttribute(seed, 4))
  return g
}

const TARGET = {
  idle: { amp: 0.11, speed: 0.55, swirl: 0, dots: 0.28 },
  you: { amp: 0.15, speed: 0.95, swirl: 0.15, dots: 0.4 },
  them: { amp: 0.15, speed: 0.95, swirl: 0.15, dots: 0.4 },
  m3: { amp: 0.15, speed: 0.95, swirl: 0.15, dots: 0.4 },
  m4: { amp: 0.15, speed: 0.95, swirl: 0.15, dots: 0.4 },
  m5: { amp: 0.15, speed: 0.95, swirl: 0.15, dots: 0.4 },
  m6: { amp: 0.15, speed: 0.95, swirl: 0.15, dots: 0.4 },
  m7: { amp: 0.15, speed: 0.95, swirl: 0.15, dots: 0.4 },
  m8: { amp: 0.15, speed: 0.95, swirl: 0.15, dots: 0.4 },
  thinking: { amp: 0.2, speed: 1.5, swirl: 1, dots: 0.95 },
} as const

function Orb({ mode, getLevel, reduced, detail = 36, control, rings = false }: Omit<OrbSceneProps, 'active' | 'onLost' | 'dpr'>) {
  const group = useRef<Group>(null)
  const invalidate = useThree((s) => s.invalidate)
  const dpr = useThree((s) => s.viewport.dpr)
  const geo = useMemo(() => new IcosahedronGeometry(1, detail), [detail])
  const haloGeo = useMemo(() => new IcosahedronGeometry(1.35, 12), [])
  const orb = useMemo(() => makeOrbMaterial(), [])
  const haloColor = useMemo(() => new Color(PALETTES.idle.b), [])
  const halo = useMemo(() => makeHaloMaterial(haloColor), [haloColor])
  const dotsGeo = useMemo(() => seeds(reduced ? 160 : 520), [reduced])
  const dots = useMemo(
    () =>
      pointsMaterial(
        SWIRL_VERTEX,
        {
          uTime: { value: 0 },
          uSwirl: { value: 0 },
          uSize: { value: 22 },
          uPixel: { value: 1 },
          uOpacity: { value: 0.3 },
          uColorA: { value: new Color(PALETTES.idle.a) },
          uColorB: { value: new Color(PALETTES.idle.b) },
        },
        false,
        HALFTONE_FRAGMENT,
      ),
    [],
  )
  const levelRef = useRef(0)
  const state = useRef({ t: Math.random() * 10, level: 0, amp: 0.11, speed: 0.55, swirl: 0, dots: 0.28, hover: 0, turn: 0 })
  const targets = useMemo(() => ({ a: new Color(), b: new Color(), rim: new Color() }), [])

  useEffect(
    () => () => {
      geo.dispose()
      haloGeo.dispose()
      dotsGeo.dispose()
      orb.dispose()
      halo.dispose()
      dots.dispose()
    },
    [geo, haloGeo, dotsGeo, orb, halo, dots],
  )

  // In reduced motion the loop only runs on demand: draw once per mode change.
  useEffect(() => {
    if (reduced) invalidate()
  }, [mode, reduced, invalidate])

  // Lets the wrapper ask for a frame after a drag or key press in reduced motion.
  useEffect(() => {
    const c = control?.current
    if (!c) return
    c.invalidate = invalidate
    return () => {
      if (c.invalidate === invalidate) c.invalidate = null
    }
  }, [control, invalidate])

  useFrame((_, delta) => {
    const s = state.current
    const dt = Math.min(delta, 0.05)
    const pal = PALETTES[mode]
    const tgt = TARGET[mode]
    const k = reduced ? 1 : 1 - Math.exp(-dt * 4)

    const raw = reduced ? 0 : Math.max(0, Math.min(1, getLevel?.() ?? 0))
    s.level += (raw - s.level) * (raw > s.level ? 0.38 : 0.09)
    levelRef.current = s.level
    // A hovering pointer makes the surface ripple faster and deeper; a press kicks it.
    const c = control?.current
    const want = c?.pointer.inside ? 1 : 0
    s.hover += (want - s.hover) * (reduced ? 1 : 1 - Math.exp(-dt * 6))
    const last = c?.pulses[c.pulses.length - 1]
    const kick = last && !reduced ? pulseStrength(performance.now() / 1000 - last.at) : 0
    s.amp += (tgt.amp + s.hover * 0.07 - s.amp) * k
    s.speed += (tgt.speed + s.hover * 0.7 - s.speed) * k
    s.swirl += (tgt.swirl - s.swirl) * k
    s.dots += (tgt.dots - s.dots) * k
    if (!reduced) s.t += dt * (s.speed + s.level * 1.4)

    targets.a.set(pal.a)
    targets.b.set(pal.b)
    targets.rim.set(pal.rim)
    const u = orb.uniforms
    u.uColorA.value.lerp(targets.a, k)
    u.uColorB.value.lerp(targets.b, k)
    u.uRim.value.lerp(targets.rim, k)
    u.uTime.value = s.t
    u.uLevel.value = s.level + kick * 0.6
    u.uAmp.value = s.amp + s.level * 0.2 + kick * 0.12
    haloColor.lerp(targets.b, k)
    halo.uniforms.uStrength.value = 1.35 + s.level * 1.4 + s.swirl * 0.4 + s.hover * 0.5 + kick * 1.4

    const du = dots.uniforms
    du.uTime.value = s.t
    du.uSwirl.value = s.swirl
    du.uOpacity.value = s.dots
    du.uPixel.value = dpr
    ;(du.uColorA.value as Color).lerp(targets.a, k)
    ;(du.uColorB.value as Color).lerp(targets.b, k)

    const g = group.current
    if (g) {
      const breathe = reduced ? 0 : Math.sin(s.t * 1.1) * 0.022
      g.scale.setScalar(1 + breathe + s.level * 0.13 + kick * 0.1)
      if (!reduced) s.turn += dt * (0.08 + s.swirl * 0.25)
      // Its own slow turn plus whatever a drag added.
      g.rotation.y = s.turn + (c?.orbit.yaw ?? 0)
      g.rotation.x = c?.orbit.pitch ?? 0
    }
  })

  return (
    <>
      {rings && <Rings mode={mode} reduced={reduced} level={levelRef} />}
      <group ref={group}>
        <mesh geometry={haloGeo} material={halo} />
        <mesh geometry={geo} material={orb} />
        <points geometry={dotsGeo} material={dots} frustumCulled={false} />
      </group>
    </>
  )
}

export default function VoiceOrbScene({ active, reduced, onLost, dpr = [1, 2], ...rest }: OrbSceneProps) {
  return (
    <Canvas
      className="orb-canvas"
      dpr={dpr}
      flat
      frameloop={frameloopFor(active, reduced)}
      camera={{ position: [0, 0, 5], fov: 38 }}
      gl={{ alpha: true, antialias: true, powerPreference: 'high-performance' }}
      style={{ pointerEvents: 'none' }}
      aria-hidden="true"
      onCreated={onSceneCreated(onLost)}
    >
      <Orb reduced={reduced} {...rest} />
    </Canvas>
  )
}
