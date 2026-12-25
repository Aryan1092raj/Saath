import { useEffect, useMemo, useRef } from 'react'
import { Canvas, useFrame, useThree } from '@react-three/fiber'
import { BufferAttribute, BufferGeometry, Color, CylinderGeometry, IcosahedronGeometry, SphereGeometry, TorusGeometry, type Group } from 'three'
import { onSceneCreated, type SceneProps } from './canvas'
import { AMBIENT_FPS, demandFrameloop, motionFps, useDemandLoop } from './demand'
import { CAPSULE, capsuleTimeline } from './depth'
import { makeShellMaterial } from './depthShaders'
import { HALFTONE_FRAGMENT, PALETTES, makeHaloMaterial, makeOrbMaterial, pointsMaterial } from './shaders'

/** After this many seconds the motes have faded and the scene stops drawing. */
export const CAPSULE_SETTLE_S = 11

const R = 0.6
const BAND = 0.26

const MOTE_VERTEX = /* glsl */ `
uniform float uTime;
uniform float uEmerge;
uniform float uFade;
uniform float uPixel;
uniform vec3 uA;
uniform vec3 uB;
attribute vec4 aSeed;
varying vec3 vColor;
varying float vAlpha;
void main() {
  float k = fract(aSeed.y + uTime * (0.16 + aSeed.z * 0.14));
  float spread = (aSeed.x - 0.5) * (0.3 + k * 3.4);
  vec3 p = vec3(spread, 0.1 + k * 2.1, (aSeed.w - 0.5) * 0.8 * k);
  p.x += sin(uTime * 0.8 + aSeed.w * 6.28) * 0.12 * k;
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  gl_PointSize = uPixel * (6.0 + 12.0 * aSeed.w) * (1.0 - k * 0.4) * (5.0 / -mv.z);
  gl_Position = projectionMatrix * mv;
  vColor = mix(uA, uB, aSeed.w);
  vAlpha = uEmerge * uFade * smoothstep(0.0, 0.12, k) * (1.0 - smoothstep(0.6, 1.0, k));
}
`

function Capsule({ reduced, active }: { reduced: boolean; active: boolean }) {
  const top = useRef<Group>(null)
  const bottom = useRef<Group>(null)
  const core = useRef<Group>(null)
  const whole = useRef<Group>(null)
  const dpr = useThree((s) => s.viewport.dpr)
  const geo = useMemo(() => {
    const motes = new BufferGeometry()
    const n = reduced ? 30 : 80
    const seed = new Float32Array(n * 4)
    for (let i = 0; i < n; i++) seed.set([Math.random(), Math.random(), Math.random(), Math.random()], i * 4)
    motes.setAttribute('position', new BufferAttribute(new Float32Array(n * 3), 3))
    motes.setAttribute('aSeed', new BufferAttribute(seed, 4))
    return {
      domeTop: new SphereGeometry(R, 40, 16, 0, Math.PI * 2, 0, Math.PI / 2),
      domeBottom: new SphereGeometry(R, 40, 16, 0, Math.PI * 2, Math.PI / 2, Math.PI / 2),
      band: new CylinderGeometry(R, R, BAND, 40, 1, true),
      seam: new TorusGeometry(R * 1.01, 0.028, 8, 56),
      core: new IcosahedronGeometry(0.3, 10),
      halo: new IcosahedronGeometry(0.42, 6),
      motes,
    }
  }, [reduced])
  const mats = useMemo(() => {
    const coreMat = makeOrbMaterial()
    coreMat.uniforms.uColorA.value.set(PALETTES.thinking.a)
    coreMat.uniforms.uColorB.value.set(PALETTES.thinking.b)
    return {
      shellTop: makeShellMaterial(PALETTES.you.a, PALETTES.you.b, PALETTES.you.rim),
      shellBottom: makeShellMaterial(PALETTES.them.a, PALETTES.them.b, PALETTES.them.rim),
      seam: makeShellMaterial(PALETTES.them.b, PALETTES.them.rim, '#ffffff'),
      core: coreMat,
      halo: makeHaloMaterial(new Color(PALETTES.thinking.b)),
      motes: pointsMaterial(
        MOTE_VERTEX,
        {
          uTime: { value: 0 },
          uEmerge: { value: 0 },
          uFade: { value: 1 },
          uPixel: { value: 1 },
          uA: { value: new Color(PALETTES.you.b) },
          uB: { value: new Color(PALETTES.them.b) },
        },
        false,
        HALFTONE_FRAGMENT,
      ),
    }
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

  const t = useRef(0)
  useDemandLoop(active, () => {
    if (reduced) return 0
    const s = t.current
    if (s < CAPSULE.emergeAt + CAPSULE.emergeFor + 0.2) return motionFps()
    return s < CAPSULE_SETTLE_S ? AMBIENT_FPS : 0
  })

  useFrame((_, delta) => {
    if (!reduced) t.current += Math.min(delta, 0.1)
    const s = t.current
    const { open, emerge } = capsuleTimeline(s, reduced)
    // a little shiver just before it opens
    const shiver = !reduced && s > CAPSULE.openAt - 0.35 && s < CAPSULE.openAt ? Math.sin(s * 60) * 0.025 : 0
    if (top.current) {
      top.current.position.set(open * 0.25, BAND / 2 + 0.02 + open * 0.62, 0)
      top.current.rotation.set(-open * 0.25, 0, -open * 0.5 + shiver)
    }
    if (bottom.current) bottom.current.position.y = -BAND / 2 - 0.02 - open * 0.1
    if (core.current) core.current.scale.setScalar(0.001 + open)
    if (whole.current) whole.current.rotation.y = reduced ? 0.4 : 0.4 + Math.sin(s * 0.4) * 0.15
    for (const m of [mats.shellTop, mats.shellBottom, mats.seam]) m.uniforms.uPixel.value = dpr
    mats.seam.uniforms.uGlow.value = 0.3 + open * 0.6
    mats.core.uniforms.uTime.value = s
    mats.core.uniforms.uLevel.value = 0.3 + emerge * 0.4
    mats.halo.uniforms.uStrength.value = 1.2 + open * 1.6
    const mu = mats.motes.uniforms
    mu.uTime.value = reduced ? 2 : s
    mu.uEmerge.value = emerge
    mu.uFade.value = reduced ? 1 : 1 - Math.max(0, Math.min(1, (s - (CAPSULE_SETTLE_S - 2.5)) / 2.5))
    mu.uPixel.value = dpr
  })

  return (
    <group position={[0, -0.55, 0]} rotation={[0.18, 0, 0.12]}>
      <group ref={whole}>
        <group ref={top}>
          <mesh geometry={geo.domeTop} material={mats.shellTop} position={[0, BAND / 2, 0]} />
          <mesh geometry={geo.band} material={mats.shellTop} />
          <mesh geometry={geo.seam} material={mats.seam} position={[0, -BAND / 2, 0]} rotation={[Math.PI / 2, 0, 0]} />
        </group>
        <group ref={bottom}>
          <mesh geometry={geo.domeBottom} material={mats.shellBottom} position={[0, -BAND / 2, 0]} />
          <mesh geometry={geo.band} material={mats.shellBottom} />
        </group>
        <group ref={core}>
          <mesh geometry={geo.halo} material={mats.halo} />
          <mesh geometry={geo.core} material={mats.core} />
        </group>
      </group>
      <points geometry={geo.motes} material={mats.motes} frustumCulled={false} />
    </group>
  )
}

export default function CapsuleScene({ active, reduced, onLost, dpr = [1, 2] }: SceneProps) {
  return (
    <Canvas
      className="capsule-canvas"
      dpr={dpr}
      flat
      frameloop={demandFrameloop(active)}
      camera={{ position: [0, 0, 5], fov: 35 }}
      gl={{ alpha: true, antialias: true }}
      style={{ pointerEvents: 'none' }}
      aria-hidden="true"
      onCreated={onSceneCreated(onLost)}
    >
      <Capsule reduced={reduced} active={active} />
    </Canvas>
  )
}
