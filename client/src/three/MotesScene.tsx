import { useEffect, useMemo, useRef } from 'react'
import { Canvas, useFrame, useThree } from '@react-three/fiber'
import { BufferAttribute, BufferGeometry, Color, type Points } from 'three'
import { frameloopFor, onSceneCreated, type SceneProps } from './canvas'
import { HALFTONE_FRAGMENT, PALETTES, pointsMaterial } from './shaders'

/** Seconds the opening burst lasts; after it the burst points are hidden for good. */
export const BURST_SECONDS = 2.2

const MOTE_VERTEX = /* glsl */ `
uniform float uTime;
uniform float uPixel;
uniform float uFade;
uniform vec3 uA;
uniform vec3 uB;
attribute vec4 aSeed;
varying vec3 vColor;
varying float vAlpha;
void main() {
  float rise = fract(aSeed.y + uTime * aSeed.z);
  vec3 p = vec3(
    aSeed.x * 4.2 + sin(uTime * 0.4 + aSeed.w * 6.28) * 0.25,
    -1.9 + rise * 3.8,
    (aSeed.w - 0.5) * 2.0
  );
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  gl_PointSize = uPixel * (10.0 + 18.0 * aSeed.w) / -mv.z;
  gl_Position = projectionMatrix * mv;
  vColor = mix(uA, uB, aSeed.w);
  vAlpha = smoothstep(0.0, 0.2, rise) * smoothstep(1.0, 0.7, rise) * 0.85 * uFade;
}
`

/**
 * A one-off celebratory burst: halftone dots fly out from the middle, slow
 * down, drift a little under "gravity" and fade. Seeds: angle, distance,
 * size and a small start delay.
 */
const BURST_VERTEX = /* glsl */ `
uniform float uT;
uniform float uPixel;
uniform vec3 uA;
uniform vec3 uB;
attribute vec4 aSeed;
varying vec3 vColor;
varying float vAlpha;
void main() {
  float local = uT - aSeed.w * 0.25;
  float prog = clamp(local / 1.5, 0.0, 1.0);
  float e = 1.0 - pow(1.0 - prog, 3.0);
  float a = aSeed.x * 6.2832;
  float dist = 1.0 + aSeed.y * 2.4;
  vec3 p = vec3(cos(a) * dist, sin(a) * dist * 0.62, (aSeed.z - 0.5) * 1.6) * e;
  p.y -= prog * prog * 0.45;
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  gl_PointSize = uPixel * (14.0 + 26.0 * aSeed.z) * (1.0 - prog * 0.55) / -mv.z;
  gl_Position = projectionMatrix * mv;
  vColor = mix(uA, uB, aSeed.y);
  vAlpha = step(0.0, local) * (1.0 - smoothstep(0.55, 1.0, prog));
}
`

function seeds(n: number, make: () => [number, number, number, number]): BufferGeometry {
  const g = new BufferGeometry()
  const seed = new Float32Array(n * 4)
  for (let i = 0; i < n; i++) seed.set(make(), i * 4)
  g.setAttribute('position', new BufferAttribute(new Float32Array(n * 3), 3))
  g.setAttribute('aSeed', new BufferAttribute(seed, 4))
  return g
}

function Motes({ reduced, burst }: { reduced: boolean; burst: boolean }) {
  const dpr = useThree((s) => s.viewport.dpr)
  const showBurst = burst && !reduced
  const t = useRef(0)
  const burstRef = useRef<Points>(null)
  const geo = useMemo(
    () => seeds(reduced ? 40 : 110, () => [Math.random() * 2 - 1, Math.random(), 0.02 + Math.random() * 0.04, Math.random()]),
    [reduced],
  )
  const burstGeo = useMemo(() => seeds(150, () => [Math.random(), Math.random(), Math.random(), Math.random()]), [])
  const mat = useMemo(
    () =>
      pointsMaterial(
        MOTE_VERTEX,
        {
          uTime: { value: 0 },
          uPixel: { value: 1 },
          uFade: { value: 1 },
          uA: { value: new Color(PALETTES.you.b) },
          uB: { value: new Color(PALETTES.them.b) },
        },
        false,
        HALFTONE_FRAGMENT,
      ),
    [],
  )
  const burstMat = useMemo(
    () =>
      pointsMaterial(
        BURST_VERTEX,
        {
          uT: { value: 0 },
          uPixel: { value: 1 },
          uA: { value: new Color(PALETTES.you.a) },
          uB: { value: new Color(PALETTES.them.b) },
        },
        false,
        HALFTONE_FRAGMENT,
      ),
    [],
  )
  useEffect(
    () => () => {
      for (const d of [geo, burstGeo, mat, burstMat]) d.dispose()
    },
    [geo, burstGeo, mat, burstMat],
  )
  useFrame(({ clock }, dt) => {
    t.current += Math.min(dt, 0.1)
    mat.uniforms.uTime.value = reduced ? 6 : clock.elapsedTime
    mat.uniforms.uPixel.value = dpr
    // The calm drift fades in as the burst settles.
    mat.uniforms.uFade.value = showBurst ? Math.min(1, Math.max(0, (t.current - 0.9) / 1.1)) : 1
    if (showBurst && burstRef.current?.visible) {
      burstMat.uniforms.uT.value = t.current
      burstMat.uniforms.uPixel.value = dpr
      if (t.current > BURST_SECONDS) burstRef.current.visible = false
    }
  })
  return (
    <>
      <points geometry={geo} material={mat} frustumCulled={false} />
      {showBurst && <points ref={burstRef} geometry={burstGeo} material={burstMat} frustumCulled={false} />}
    </>
  )
}

export default function MotesScene({ reduced, active, onLost, dpr = [1, 2], burst = false }: SceneProps & { burst?: boolean }) {
  return (
    <Canvas
      className="motes-canvas"
      dpr={dpr}
      flat
      frameloop={frameloopFor(active, reduced)}
      camera={{ position: [0, 0, 5], fov: 45 }}
      gl={{ alpha: true, antialias: false }}
      style={{ pointerEvents: 'none' }}
      aria-hidden="true"
      onCreated={onSceneCreated(onLost)}
    >
      <Motes reduced={reduced} burst={burst} />
    </Canvas>
  )
}
