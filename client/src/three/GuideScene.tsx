import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Canvas, useFrame, useThree } from '@react-three/fiber'
import {
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  CanvasTexture,
  Color,
  IcosahedronGeometry,
  PlaneGeometry,
  ShaderMaterial,
  SRGBColorSpace,
  type Group,
} from 'three'
import { onSceneCreated, type SceneProps } from './canvas'
import { AMBIENT_FPS, demandFrameloop, useDemandLoop } from './demand'
import { demoPrint, type GuideVignette } from './depth'
import { makePaperMaterial, makeShellMaterial } from './depthShaders'
import { HALFTONE_FRAGMENT, PALETTES, makeOrbMaterial, pointsMaterial } from './shaders'
import { Voiceprint } from './VoiceprintScene'
import { shade } from '../lib/theme'

export interface GuideSceneProps extends SceneProps {
  vignette: GuideVignette
}

/** Shared clock for the vignettes: seconds since this vignette appeared (frozen in reduced motion). */
function useLocalTime(reduced: boolean) {
  const t = useRef(reduced ? 2.5 : 0)
  useFrame((_, dt) => {
    if (!reduced) t.current += Math.min(dt, 0.1)
  })
  return t
}

function points(n: number, fill: (i: number) => [number, number, number, number]): BufferGeometry {
  const g = new BufferGeometry()
  const seed = new Float32Array(n * 4)
  for (let i = 0; i < n; i++) seed.set(fill(i), i * 4)
  g.setAttribute('position', new BufferAttribute(new Float32Array(n * 3), 3))
  g.setAttribute('aSeed', new BufferAttribute(seed, 4))
  return g
}

function useDisposable<T extends { dispose(): void }>(make: () => T[]): T[] {
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const list = useMemo(make, [])
  useEffect(() => () => list.forEach((d) => d.dispose()), [list])
  return list
}

/** Each vignette grows in from slightly smaller when its step opens. */
function Enter({ reduced, children }: { reduced: boolean; children: ReactNode }) {
  const g = useRef<Group>(null)
  const t = useLocalTime(reduced)
  useFrame(() => {
    const k = reduced ? 1 : Math.min(1, t.current / 0.6)
    const e = 1 - (1 - k) ** 3
    g.current?.scale.setScalar(0.82 + 0.18 * e)
  })
  return <group ref={g}>{children}</group>
}

/* ---------- 1: two orbs talking, dots running between them ---------- */

const ARC_VERTEX = /* glsl */ `
uniform float uTime;
uniform float uPixel;
uniform vec3 uA;
uniform vec3 uB;
attribute vec4 aSeed;
varying vec3 vColor;
varying float vAlpha;
void main() {
  float t = aSeed.x;
  vec2 a = vec2(-1.1, -0.1), c = vec2(0.0, 1.05), b = vec2(1.1, -0.1);
  vec2 q = mix(mix(a, c, t), mix(c, b, t), t);
  vec3 p = vec3(q, sin(t * 3.14159) * 0.3);
  float turn = floor(uTime * 0.42);
  float head = fract(uTime * 0.42);
  float along = mod(turn, 2.0) < 1.0 ? t : 1.0 - t;
  float lit = exp(-pow((along - head * 1.3 + 0.15) * 7.0, 2.0));
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  gl_PointSize = uPixel * (7.0 + 10.0 * lit) * (5.0 / -mv.z);
  gl_Position = projectionMatrix * mv;
  vColor = mix(uA, uB, t);
  vAlpha = 0.22 + 0.78 * lit;
}
`

function Talk({ reduced }: { reduced: boolean }) {
  const dpr = useThree((s) => s.viewport.dpr)
  const t = useLocalTime(reduced)
  const [ball, arcGeo] = useDisposable(() => [new IcosahedronGeometry(0.48, 18), points(44, (i) => [i / 43, 0, 0, 0])]) as [
    IcosahedronGeometry,
    BufferGeometry,
  ]
  const [you, them, arc] = useDisposable(() => {
    const y = makeOrbMaterial()
    const m = makeOrbMaterial()
    m.uniforms.uColorA.value.set(PALETTES.them.a)
    m.uniforms.uColorB.value.set(PALETTES.them.b)
    m.uniforms.uRim.value.set(PALETTES.them.rim)
    y.uniforms.uColorB.value.set(PALETTES.you.b)
    return [
      y,
      m,
      pointsMaterial(
        ARC_VERTEX,
        { uTime: { value: 0 }, uPixel: { value: 1 }, uA: { value: new Color(PALETTES.you.a) }, uB: { value: new Color(PALETTES.them.b) } },
        false,
        HALFTONE_FRAGMENT,
      ),
    ]
  }) as [ReturnType<typeof makeOrbMaterial>, ReturnType<typeof makeOrbMaterial>, ShaderMaterial]
  const left = useRef<Group>(null)
  const right = useRef<Group>(null)

  useFrame(() => {
    const s = t.current
    const turn = Math.floor(s * 0.42) % 2 === 0
    const head = (s * 0.42) % 1
    const speak = Math.sin(Math.min(1, head * 2.2) * Math.PI) * (reduced ? 0 : 1)
    you.uniforms.uTime.value = s
    them.uniforms.uTime.value = s + 3
    you.uniforms.uLevel.value = turn ? speak : 0
    them.uniforms.uLevel.value = turn ? 0 : speak
    arc.uniforms.uTime.value = reduced ? 0.6 : s
    arc.uniforms.uPixel.value = dpr
    left.current?.scale.setScalar(1 + (turn ? speak * 0.12 : 0))
    right.current?.scale.setScalar(1 + (turn ? 0 : speak * 0.12))
  })

  return (
    <>
      <group ref={left} position={[-1.2, -0.25, 0]}>
        <mesh geometry={ball} material={you} />
      </group>
      <group ref={right} position={[1.2, -0.25, 0]}>
        <mesh geometry={ball} material={them} />
      </group>
      <points geometry={arcGeo} material={arc} frustumCulled={false} />
    </>
  )
}

/* ---------- 3: the room code as six tiles that flip in ---------- */

const TILE_FACE_VERTEX = /* glsl */ `
varying vec2 vUv;
void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }
`
const TILE_FACE_FRAGMENT = /* glsl */ `
uniform sampler2D uAtlas;
uniform float uCell;
varying vec2 vUv;
void main() {
  vec4 c = texture2D(uAtlas, vec2((uCell + vUv.x) / 6.0, vUv.y));
  gl_FragColor = c;
  #include <colorspace_fragment>
}
`

function codeAtlas(code: string): CanvasTexture | null {
  if (typeof document === 'undefined') return null
  const cv = document.createElement('canvas')
  cv.width = 6 * 64
  cv.height = 88
  const g = cv.getContext('2d')
  if (!g) return null
  for (let i = 0; i < 6; i++) {
    const x = i * 64
    g.fillStyle = shade('--chip', '#2e2119')
    g.fillRect(x, 0, 64, 88)
    g.fillStyle = PALETTES.them.b
    g.globalAlpha = 0.16
    for (let dy = 6; dy < 88; dy += 8) for (let dx = 6; dx < 64; dx += 8) g.fillRect(x + dx, dy, 2, 2)
    g.globalAlpha = 1
    g.font = '600 52px "JetBrains Mono", ui-monospace, monospace'
    g.textAlign = 'center'
    g.textBaseline = 'middle'
    g.fillText(code[i] ?? '', x + 32, 47)
  }
  const tex = new CanvasTexture(cv)
  tex.colorSpace = SRGBColorSpace
  return tex
}

function Code({ reduced }: { reduced: boolean }) {
  const t = useLocalTime(reduced)
  const dpr = useThree((s) => s.viewport.dpr)
  const [box, face] = useDisposable(() => [new BoxGeometry(0.5, 0.68, 0.14), new PlaneGeometry(0.44, 0.6)]) as [BoxGeometry, PlaneGeometry]
  const atlas = useMemo(() => codeAtlas('K7PM4Q'), [])
  const body = useMemo(() => makeShellMaterial(PALETTES.you.a, shade('--you-hi', '#ffb27a'), PALETTES.you.rim), [])
  const faces = useMemo(
    () =>
      Array.from(
        { length: 6 },
        (_, i) =>
          new ShaderMaterial({
            uniforms: { uAtlas: { value: atlas }, uCell: { value: i } },
            vertexShader: TILE_FACE_VERTEX,
            fragmentShader: TILE_FACE_FRAGMENT,
          }),
      ),
    [atlas],
  )
  useEffect(
    () => () => {
      atlas?.dispose()
      body.dispose()
      faces.forEach((f) => f.dispose())
    },
    [atlas, body, faces],
  )
  const tiles = useRef<(Group | null)[]>([])

  useFrame(() => {
    const s = t.current
    body.uniforms.uPixel.value = dpr
    tiles.current.forEach((g, i) => {
      if (!g) return
      const k = reduced ? 1 : Math.max(0, Math.min(1, s * 1.8 - i * 0.28))
      const e = 1 - (1 - k) ** 3
      g.rotation.x = (1 - e) * -Math.PI * 0.5
      g.position.y = reduced ? 0 : Math.sin(s * 2.1 + i * 0.7) * 0.05 * e
      g.rotation.y = -0.18 + (i - 2.5) * 0.03
    })
  })

  return (
    <group rotation={[0.12, 0, 0]}>
      {Array.from({ length: 6 }, (_, i) => (
        <group key={i} ref={(g) => void (tiles.current[i] = g)} position={[(i - 2.5) * 0.6, 0, 0]}>
          <mesh geometry={box} material={body} />
          {atlas && <mesh geometry={face} material={faces[i]} position={[0, 0, 0.072]} />}
        </group>
      ))}
    </group>
  )
}

/* ---------- 4: hold to talk: an orb with a ring that fills while held ---------- */

const RING_VERTEX = /* glsl */ `
uniform float uFill;
uniform float uPixel;
uniform vec3 uA;
uniform vec3 uDim;
attribute vec4 aSeed;
varying vec3 vColor;
varying float vAlpha;
void main() {
  float u = aSeed.x;
  float a = 1.5707963 - u * 6.2831853;
  vec3 p = vec3(cos(a), sin(a), 0.0) * 1.28;
  float on = step(u, uFill);
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  gl_PointSize = uPixel * mix(6.0, 10.0, on) * (5.0 / -mv.z);
  gl_Position = projectionMatrix * mv;
  vColor = mix(uDim, uA, on);
  vAlpha = mix(0.35, 1.0, on);
}
`

function Hold({ reduced }: { reduced: boolean }) {
  const t = useLocalTime(reduced)
  const dpr = useThree((s) => s.viewport.dpr)
  const [ball, ring] = useDisposable(() => [new IcosahedronGeometry(0.78, 24), points(72, (i) => [i / 72, 0, 0, 0])]) as [
    IcosahedronGeometry,
    BufferGeometry,
  ]
  const [orb, dots] = useDisposable(() => [
    makeOrbMaterial(),
    pointsMaterial(
      RING_VERTEX,
      { uFill: { value: 0 }, uPixel: { value: 1 }, uA: { value: new Color(PALETTES.you.a) }, uDim: { value: new Color(shade('--chip-2', '#5a3a28')) } },
      false,
      HALFTONE_FRAGMENT,
    ),
  ]) as [ReturnType<typeof makeOrbMaterial>, ShaderMaterial]
  const g = useRef<Group>(null)

  useFrame(() => {
    const s = t.current
    // hold for 2.4 s (the ring fills to 0:12 of 0:30), let go, rest, repeat
    const cycle = s % 3.6
    const held = cycle < 2.4
    const fill = reduced ? 0.4 : held ? (cycle / 2.4) * 0.4 : 0.4 * Math.max(0, 1 - (cycle - 2.4) * 2)
    orb.uniforms.uTime.value = s
    orb.uniforms.uLevel.value = held && !reduced ? 0.45 + 0.35 * Math.sin(s * 9) * Math.sin(s * 3.1) : 0
    dots.uniforms.uFill.value = fill
    dots.uniforms.uPixel.value = dpr
    g.current?.scale.setScalar(held && !reduced ? 0.95 : 1)
  })

  return (
    <>
      <group ref={g}>
        <mesh geometry={ball} material={orb} />
      </group>
      <points geometry={ring} material={dots} frustumCulled={false} />
    </>
  )
}

/* ---------- 5: memory motes rising into a little card ---------- */

const RISE_VERTEX = /* glsl */ `
uniform float uTime;
uniform float uPixel;
uniform vec3 uA;
uniform vec3 uB;
attribute vec4 aSeed;
varying vec3 vColor;
varying float vAlpha;
void main() {
  float k = fract(aSeed.y + uTime * (0.12 + aSeed.z * 0.1));
  vec3 p = vec3(mix((aSeed.x - 0.5) * 3.0, (aSeed.x - 0.5) * 1.2, k), -1.7 + k * 2.2, 0.4 + aSeed.w * 0.4);
  p.x += sin(uTime + aSeed.w * 6.28) * 0.08;
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  gl_PointSize = uPixel * (6.0 + 10.0 * aSeed.w) * (5.0 / -mv.z);
  gl_Position = projectionMatrix * mv;
  vColor = mix(uA, uB, aSeed.w);
  vAlpha = smoothstep(0.0, 0.2, k) * (1.0 - smoothstep(0.75, 1.0, k));
}
`

function Memory({ reduced }: { reduced: boolean }) {
  const t = useLocalTime(reduced)
  const dpr = useThree((s) => s.viewport.dpr)
  const [card, motes] = useDisposable(() => [
    new PlaneGeometry(2.1, 1.5),
    points(70, (i) => [((i * 37) % 70) / 70, ((i * 53) % 70) / 70, ((i * 11) % 7) / 7, ((i * 29) % 13) / 13]),
  ]) as [PlaneGeometry, BufferGeometry]
  const [paper, rise] = useDisposable(() => [
    makePaperMaterial(1),
    pointsMaterial(
      RISE_VERTEX,
      { uTime: { value: 0 }, uPixel: { value: 1 }, uA: { value: new Color(PALETTES.you.a) }, uB: { value: new Color(PALETTES.them.b) } },
      false,
      HALFTONE_FRAGMENT,
    ),
  ]) as [ReturnType<typeof makePaperMaterial>, ShaderMaterial]
  const g = useRef<Group>(null)

  useFrame(() => {
    const s = t.current
    paper.uniforms.uPixel.value = dpr
    paper.uniforms.uWritten.value = reduced ? 1 : Math.min(1, s / 3)
    rise.uniforms.uTime.value = reduced ? 3 : s
    rise.uniforms.uPixel.value = dpr
    if (g.current) {
      g.current.rotation.y = -0.28 + (reduced ? 0 : Math.sin(s * 0.5) * 0.08)
      g.current.position.y = 0.35 + (reduced ? 0 : Math.sin(s * 0.9) * 0.04)
    }
  })

  return (
    <>
      <group ref={g} rotation={[-0.12, -0.28, 0.04]}>
        <mesh geometry={card} material={paper} />
      </group>
      <points geometry={motes} material={rise} frustumCulled={false} />
    </>
  )
}

const DEMO_PRINT = demoPrint()

/** 2: the voiceprint draws itself as you read, closes into a solid ring, and starts over. */
function Print({ reduced, active }: { reduced: boolean; active: boolean }) {
  const t = useLocalTime(reduced)
  const [sweep, setSweep] = useState(reduced ? 1 : 0)
  useFrame(() => {
    if (!reduced) setSweep(Math.min(1, Math.round(((t.current % 4.8) / 2.4) * 40) / 40))
  })
  return <Voiceprint state={sweep < 1 ? 'recording' : 'done'} bins={DEMO_PRINT} sweep={sweep} spin reduced={reduced} active={active} />
}

function Vignettes({ vignette, reduced, active }: { vignette: GuideVignette; reduced: boolean; active: boolean }) {
  // Illustrations move gently all the time; in reduced motion each step is one still frame.
  const kick = useDemandLoop(active, () => (reduced ? 0 : AMBIENT_FPS))
  useEffect(() => kick.current(), [vignette, kick])
  return (
    <Enter key={vignette} reduced={reduced}>
      {vignette === 'talk' && <Talk reduced={reduced} />}
      {vignette === 'print' && <Print reduced={reduced} active={active} />}
      {vignette === 'code' && <Code reduced={reduced} />}
      {vignette === 'hold' && <Hold reduced={reduced} />}
      {vignette === 'motes' && <Memory reduced={reduced} />}
    </Enter>
  )
}

export default function GuideScene({ active, reduced, onLost, dpr = [1, 2], vignette }: GuideSceneProps) {
  return (
    <Canvas
      className="guide-canvas"
      dpr={dpr}
      flat
      frameloop={demandFrameloop(active)}
      camera={{ position: [0, 0, 5], fov: 38 }}
      gl={{ alpha: true, antialias: true }}
      style={{ pointerEvents: 'none' }}
      aria-hidden="true"
      onCreated={onSceneCreated(onLost)}
    >
      <Vignettes vignette={vignette} reduced={reduced} active={active} />
    </Canvas>
  )
}
