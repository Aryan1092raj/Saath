import { useEffect, useMemo, useRef } from 'react'
import { Canvas, useFrame, useThree } from '@react-three/fiber'
import { BoxGeometry, Color, CylinderGeometry, InstancedMesh, Matrix4, ShaderMaterial, type Group } from 'three'
import { onSceneCreated, type SceneProps } from './canvas'
import { AMBIENT_FPS, demandFrameloop, useDemandLoop } from './demand'
import { PALETTES } from './shaders'
import { shade } from '../lib/theme'

export interface DiscSceneProps extends SceneProps {
  mine: boolean
}

const DISC_VERTEX = /* glsl */ `
varying vec2 vUv;
varying vec3 vNormal;
varying vec3 vPos;
void main() {
  vUv = uv;
  vPos = position;
  vNormal = normal;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`

/** A record seen from above: halftone grooves, a dark label ring, and a sheen that stays put while it turns. */
const DISC_FRAGMENT = /* glsl */ `
uniform vec3 uA;
uniform vec3 uB;
uniform vec3 uBg;
uniform float uSpin;
uniform float uPixel;
varying vec2 vUv;
varying vec3 vNormal;
varying vec3 vPos;
void main() {
  // the caps face up (y); the side band gets the plain colour
  vec2 p = vPos.xz;
  float r = length(p);
  float ang = atan(p.y, p.x);
  vec3 col = mix(uA, uB, 0.35 + 0.35 * sin(ang * 2.0));
  // grooves: fine rings, drawn as halftone dots along each ring
  float groove = 0.5 + 0.5 * sin(r * 70.0);
  float along = 0.5 + 0.5 * sin(ang * r * 46.0);
  float dot = step(0.62, groove) * step(0.35, along);
  col = mix(col, uBg, dot * 0.45 * step(0.36, r));
  // label and spindle hole
  col = mix(col, uBg, 1.0 - smoothstep(0.33, 0.345, r));
  col = mix(col, uB, (1.0 - smoothstep(0.2, 0.215, r)) * smoothstep(0.06, 0.075, r));
  col = mix(col, uBg, 1.0 - smoothstep(0.05, 0.06, r));
  // a fixed sheen: two bright wedges across the record (light doesn't turn with it)
  float wedge = pow(abs(cos(ang + uSpin - 0.7)), 18.0) * smoothstep(0.36, 0.6, r);
  col += vec3(1.0, 0.93, 0.85) * wedge * 0.35;
  if (abs(vNormal.y) < 0.5) col = uA * 0.6;
  gl_FragColor = vec4(col, 1.0);
  #include <colorspace_fragment>
}
`

const BAR_FRAGMENT = /* glsl */ `
uniform vec3 uA;
void main() { gl_FragColor = vec4(uA, 1.0);
  #include <colorspace_fragment>
}
`
const BAR_VERTEX = /* glsl */ `
void main() { gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0); }
`

const BARS = 16

function Disc({ mine, reduced, active }: { mine: boolean; reduced: boolean; active: boolean }) {
  const spinner = useRef<Group>(null)
  const dpr = useThree((s) => s.viewport.dpr)
  const pal = mine ? PALETTES.you : PALETTES.them
  const geo = useMemo(() => ({ disc: new CylinderGeometry(1, 1, 0.05, 72, 1), bar: new BoxGeometry(0.07, 0.3, 0.07) }), [])
  const disc = useMemo(
    () =>
      new ShaderMaterial({
        uniforms: {
          uA: { value: new Color(pal.a) },
          uB: { value: new Color(pal.b) },
          uBg: { value: new Color(shade('--on-accent', '#140e0b')) },
          uSpin: { value: 0 },
          uPixel: { value: 1 },
        },
        vertexShader: DISC_VERTEX,
        fragmentShader: DISC_FRAGMENT,
      }),
    [pal],
  )
  const barMat = useMemo(
    () => new ShaderMaterial({ uniforms: { uA: { value: new Color(pal.b) } }, vertexShader: BAR_VERTEX, fragmentShader: BAR_FRAGMENT }),
    [pal],
  )
  const bars = useMemo(() => new InstancedMesh(geo.bar, barMat, BARS), [geo, barMat])
  useEffect(
    () => () => {
      geo.disc.dispose()
      geo.bar.dispose()
    },
    [geo],
  )
  useEffect(
    () => () => {
      disc.dispose()
      barMat.dispose()
      bars.dispose()
    },
    [disc, barMat, bars],
  )

  const t = useRef(0)
  const m = useMemo(() => new Matrix4(), [])
  const sc = useMemo(() => new Matrix4(), [])
  useDemandLoop(active, () => (reduced ? 0 : AMBIENT_FPS))

  useFrame((_, delta) => {
    if (!reduced) t.current += Math.min(delta, 0.1)
    const s = t.current
    disc.uniforms.uPixel.value = dpr
    // the label turns with the record; the sheen is applied against it so it looks fixed
    if (spinner.current) spinner.current.rotation.y = -s * 2.6
    disc.uniforms.uSpin.value = s * 2.6
    for (let i = 0; i < BARS; i++) {
      const a = (i / BARS) * Math.PI * 2
      const h = reduced ? 0.6 : 0.45 + 0.55 * Math.abs(Math.sin(s * 5 + i * 1.7) * Math.sin(s * 2.3 + i))
      m.makeTranslation(Math.cos(a) * 1.26, 0.02, Math.sin(a) * 1.26)
      sc.makeScale(1, h, 1)
      m.multiply(sc)
      bars.setMatrixAt(i, m)
    }
    bars.instanceMatrix.needsUpdate = true
  })

  return (
    <group rotation={[0.72, 0, 0.08]}>
      <group ref={spinner}>
        <mesh geometry={geo.disc} material={disc} />
      </group>
      <primitive object={bars} />
    </group>
  )
}

export default function DiscScene({ active, reduced, onLost, dpr = [1, 2], mine }: DiscSceneProps) {
  return (
    <Canvas
      className="disc-canvas"
      dpr={dpr}
      flat
      frameloop={demandFrameloop(active)}
      camera={{ position: [0, 0, 4.2], fov: 40 }}
      gl={{ alpha: true, antialias: true }}
      style={{ pointerEvents: 'none' }}
      aria-hidden="true"
      onCreated={onSceneCreated(onLost)}
    >
      <Disc mine={mine} reduced={reduced} active={active} />
    </Canvas>
  )
}
