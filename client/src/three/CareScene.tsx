import { useEffect, useMemo, useRef, type RefObject } from 'react'
import { Canvas, useFrame, useThree } from '@react-three/fiber'
import { AdditiveBlending, BufferAttribute, BufferGeometry, Color, PlaneGeometry, ShaderMaterial, type Group } from 'three'
import { onSceneCreated, type SceneProps } from './canvas'
import { AMBIENT_FPS, demandFrameloop, useDemandLoop } from './demand'
import { careBreath, careGlow } from './depth'
import { SPARKLE_FRAGMENT } from './depthShaders'
import { HALFTONE_FRAGMENT, PALETTES, pointsMaterial } from './shaders'
import type { OrbitControl } from '../hooks/useOrbitControl'

export interface CareSceneProps extends SceneProps {
  open: number
  control?: RefObject<OrbitControl>
}

const HEART_VERTEX = /* glsl */ `
uniform float uTime;
uniform float uPeriod;
uniform float uGlow;
uniform float uHover;
uniform float uPixel;
uniform vec3 uA;
uniform vec3 uB;
attribute vec2 aSeed;
varying vec3 vColor;
varying float vAlpha;
void main() {
  float beat = sin(uTime * 6.2831853 / uPeriod);
  float breathe = 1.0 + 0.05 * beat + 0.018 * sin(uTime * 1.7 + aSeed.y * 6.2831853);
  vec3 p = position * breathe;
  p += normalize(position + vec3(0.0, 0.0, 0.001)) * uHover * 0.08 * aSeed.x;
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  gl_PointSize = uPixel * (5.0 + 8.0 * aSeed.x) * (0.65 + 0.55 * uGlow) * (5.0 / -mv.z);
  gl_Position = projectionMatrix * mv;
  float h = clamp(position.y * 0.5 + 0.5, 0.0, 1.0);
  vec3 col = mix(uA, uB, h);
  float core = 1.0 - clamp(length(position.xy) * 1.1, 0.0, 1.0);
  vColor = mix(col, vec3(1.0, 0.95, 0.86), uGlow * 0.45 * core);
  vAlpha = (0.3 + 0.7 * uGlow) * (0.45 + 0.55 * aSeed.x) * (0.75 + 0.25 * beat * uGlow);
}
`

const SPARKLE_VERTEX = /* glsl */ `
uniform float uTime;
uniform float uHover;
uniform float uPixel;
uniform vec3 uA;
attribute vec2 aSeed;
varying vec3 vColor;
varying float vAlpha;
void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  float tw = 0.5 + 0.5 * sin(uTime * (2.0 + aSeed.x * 2.0) + aSeed.y * 6.2831853);
  gl_PointSize = uPixel * (14.0 + 14.0 * aSeed.x) * (0.6 + 0.4 * tw) * (5.0 / -mv.z);
  gl_Position = projectionMatrix * mv;
  vColor = uA;
  vAlpha = uHover * tw;
}
`

const GLOW_VERTEX = /* glsl */ `
varying vec2 vUv;
void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }
`

const GLOW_FRAGMENT = /* glsl */ `
uniform vec3 uColor;
uniform float uGlow;
varying vec2 vUv;
void main() {
  float d = length(vUv - 0.5) * 2.0;
  float a = pow(max(0.0, 1.0 - d), 2.2) * uGlow * 0.55;
  gl_FragColor = vec4(uColor * a, a);
  #include <colorspace_fragment>
}
`

/** Points filling a heart (the classic parametric curve), puffed out in depth at the middle. */
function heartCloud(n: number): BufferGeometry {
  const pos = new Float32Array(n * 3)
  const seed = new Float32Array(n * 2)
  for (let i = 0; i < n; i++) {
    const t = Math.random() * Math.PI * 2
    const s = Math.sqrt(Math.random())
    const x = 16 * Math.sin(t) ** 3
    const y = 13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t)
    const k = s / 17
    const depth = Math.sqrt(Math.max(0, 1 - s * s)) * 0.42
    pos.set([x * k, y * k + 0.15, (Math.random() * 2 - 1) * depth], i * 3)
    seed.set([Math.random(), Math.random()], i * 2)
  }
  const g = new BufferGeometry()
  g.setAttribute('position', new BufferAttribute(pos, 3))
  g.setAttribute('aSeed', new BufferAttribute(seed, 2))
  return g
}

function sparkles(n: number): BufferGeometry {
  const pos = new Float32Array(n * 3)
  const seed = new Float32Array(n * 2)
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2 + 0.4
    const r = 1.18 + ((i * 37) % 7) * 0.05
    pos.set([Math.cos(a) * r, Math.sin(a) * r * 0.9 + 0.05, 0.3], i * 3)
    seed.set([((i * 13) % 5) / 5, i / n], i * 2)
  }
  const g = new BufferGeometry()
  g.setAttribute('position', new BufferAttribute(pos, 3))
  g.setAttribute('aSeed', new BufferAttribute(seed, 2))
  return g
}

function Lantern({ open, reduced, active, control }: Omit<CareSceneProps, 'onLost' | 'dpr'>) {
  const group = useRef<Group>(null)
  const dpr = useThree((s) => s.viewport.dpr)
  const geo = useMemo(() => ({ heart: heartCloud(reduced ? 520 : 1200), spark: sparkles(12), glow: new PlaneGeometry(3.2, 3.2) }), [reduced])
  const mats = useMemo(() => {
    const heart = pointsMaterial(
      HEART_VERTEX,
      {
        uTime: { value: 0 },
        uPeriod: { value: 5 },
        uGlow: { value: 0.2 },
        uHover: { value: 0 },
        uPixel: { value: 1 },
        uA: { value: new Color(PALETTES.you.a) },
        uB: { value: new Color(PALETTES.them.b) },
      },
      false,
      HALFTONE_FRAGMENT,
    )
    const spark = pointsMaterial(
      SPARKLE_VERTEX,
      { uTime: { value: 0 }, uHover: { value: 0 }, uPixel: { value: 1 }, uA: { value: new Color(PALETTES.them.rim) } },
      true,
      SPARKLE_FRAGMENT,
    )
    const glow = new ShaderMaterial({
      uniforms: { uColor: { value: new Color(PALETTES.you.b) }, uGlow: { value: 0.2 } },
      vertexShader: GLOW_VERTEX,
      fragmentShader: GLOW_FRAGMENT,
      transparent: true,
      depthWrite: false,
      blending: AdditiveBlending,
    })
    return { heart, spark, glow }
  }, [])
  useEffect(
    () => () => {
      for (const g of Object.values(geo)) g.dispose()
    },
    [geo],
  )
  useEffect(
    () => () => {
      for (const m of Object.values(mats)) m.dispose()
    },
    [mats],
  )

  const s = useRef({ t: Math.random() * 10, glow: careGlow(open), hover: 0 })
  const goal = careGlow(open)
  const kick = useDemandLoop(
    active,
    () => {
      const c = control?.current
      const hover = c?.pointer.inside || c?.hover === 'focus' ? 1 : 0
      const settling = Math.abs(s.current.glow - goal) > 0.002 || Math.abs(s.current.hover - hover) > 0.01
      if (reduced) return settling ? AMBIENT_FPS : 0
      return AMBIENT_FPS
    },
    control,
  )
  useEffect(() => kick.current(), [open, reduced, kick])

  useFrame((_, delta) => {
    const st = s.current
    const dt = Math.min(delta, 0.1)
    const c = control?.current
    const hover = c?.pointer.inside || c?.hover === 'focus' ? 1 : 0
    const k = reduced ? 1 : 1 - Math.exp(-dt * 3)
    st.glow += (goal - st.glow) * k
    st.hover += (hover - st.hover) * (reduced ? 1 : 1 - Math.exp(-dt * 6))
    if (!reduced) st.t += dt

    const hu = mats.heart.uniforms
    hu.uTime.value = st.t
    hu.uPeriod.value = careBreath(open)
    hu.uGlow.value = st.glow
    hu.uHover.value = st.hover
    hu.uPixel.value = dpr
    const su = mats.spark.uniforms
    su.uTime.value = reduced ? 1.2 : st.t
    su.uHover.value = st.hover
    su.uPixel.value = dpr
    mats.glow.uniforms.uGlow.value = st.glow * (reduced ? 1 : 0.9 + 0.1 * Math.sin((st.t * Math.PI * 2) / careBreath(open)))

    const g = group.current
    if (g) {
      g.rotation.y = (c?.orbit.yaw ?? 0) + (reduced ? 0 : Math.sin(st.t * 0.3) * 0.18)
      g.rotation.x = c?.orbit.pitch ?? 0
    }
  })

  return (
    <group ref={group}>
      <mesh geometry={geo.glow} material={mats.glow} position={[0, 0, -0.5]} />
      <points geometry={geo.heart} material={mats.heart} frustumCulled={false} />
      <points geometry={geo.spark} material={mats.spark} frustumCulled={false} />
    </group>
  )
}

export default function CareScene({ active, reduced, onLost, dpr = [1, 2], ...rest }: CareSceneProps) {
  return (
    <Canvas
      className="care-canvas"
      dpr={dpr}
      flat
      frameloop={demandFrameloop(active)}
      camera={{ position: [0, 0, 4.6], fov: 40 }}
      gl={{ alpha: true, antialias: false }}
      style={{ pointerEvents: 'none' }}
      aria-hidden="true"
      onCreated={onSceneCreated(onLost)}
    >
      <Lantern active={active} reduced={reduced} {...rest} />
    </Canvas>
  )
}
