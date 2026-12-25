import { useEffect, useMemo, useRef, type RefObject } from 'react'
import { Canvas, useFrame, useThree } from '@react-three/fiber'
import { BoxGeometry, Color, IcosahedronGeometry, LatheGeometry, PlaneGeometry, Vector2, type Group } from 'three'
import type { OrbitControl } from '../hooks/useOrbitControl'
import { onSceneCreated, type SceneProps } from './canvas'
import { AMBIENT_FPS, demandFrameloop, useDemandLoop } from './demand'
import { makePaperMaterial, makeShellMaterial } from './depthShaders'
import { PALETTES, makeHaloMaterial, makeOrbMaterial } from './shaders'

export type Keepsake = 'diya' | 'book'

interface PartProps {
  reduced: boolean
  /** Seconds the scene has been running. */
  clock: RefObject<number>
}

function useDispose(things: Record<string, { dispose(): void }>) {
  useEffect(
    () => () => {
      for (const x of Object.values(things)) x.dispose()
    },
    [things],
  )
}

/** Wishes: a clay lamp with a flame that sways. */
function Diya({ reduced, clock }: PartProps) {
  const flame = useRef<Group>(null)
  const dpr = useThree((s) => s.viewport.dpr)
  const geo = useMemo(() => {
    // the bowl's outline from the foot, round the lip and down the inside
    const outline = [[0, -0.5], [0.34, -0.5], [0.38, -0.42], [0.72, -0.2], [0.95, 0.1], [1, 0.2], [0.9, 0.2], [0.6, -0.06], [0, -0.16]]
    return {
      bowl: new LatheGeometry(outline.map(([x, y]) => new Vector2(x, y)), 48),
      flame: new IcosahedronGeometry(0.26, 10),
      halo: new IcosahedronGeometry(0.62, 6),
    }
  }, [])
  const mats = useMemo(() => {
    const fire = makeOrbMaterial()
    fire.uniforms.uColorA.value.set(PALETTES.you.a)
    fire.uniforms.uColorB.value.set(PALETTES.them.b)
    return {
      bowl: makeShellMaterial(PALETTES.you.a, PALETTES.you.b, PALETTES.you.rim),
      fire,
      halo: makeHaloMaterial(new Color(PALETTES.them.b)),
    }
  }, [])
  useDispose(geo)
  useDispose(mats)
  useFrame(() => {
    const t = clock.current
    const sway = reduced ? 0 : Math.sin(t * 2.1) * 0.06 + Math.sin(t * 5.3) * 0.03
    if (flame.current) {
      flame.current.rotation.z = sway
      flame.current.scale.y = reduced ? 1 : 1 + Math.sin(t * 3.7) * 0.05
    }
    mats.bowl.uniforms.uPixel.value = dpr
    mats.bowl.uniforms.uGlow.value = 0.3
    mats.fire.uniforms.uTime.value = t
    mats.fire.uniforms.uLevel.value = 0.25
    mats.halo.uniforms.uStrength.value = 1.5 + sway * 4
  })
  return (
    <group position={[0, -0.3, 0]} rotation={[0.42, 0, 0]}>
      <mesh geometry={geo.bowl} material={mats.bowl} />
      <group ref={flame} position={[0, 0.02, 0]}>
        <mesh geometry={geo.halo} material={mats.halo} position={[0, 0.5, 0]} />
        <mesh geometry={geo.flame} material={mats.fire} position={[0, 0.46, 0]} scale={[0.72, 1.7, 0.72]} />
      </group>
    </group>
  )
}

const PAGE_W = 1.05
const PAGE_H = 1.4
const TURN_EVERY_S = 6

/** One page, hinged on the spine at x = 0 and bowed like paper. */
function pageGeometry(bow: number): PlaneGeometry {
  const g = new PlaneGeometry(PAGE_W, PAGE_H, 14, 1)
  g.translate(PAGE_W / 2, 0, 0)
  const p = g.attributes.position
  for (let i = 0; i < p.count; i++) p.setZ(i, Math.sin((p.getX(i) / PAGE_W) * Math.PI) * bow)
  g.computeVertexNormals()
  return g
}

/** Memory book: an open book that turns a page now and then. */
function Book({ reduced, clock }: PartProps) {
  const turning = useRef<Group>(null)
  const dpr = useThree((s) => s.viewport.dpr)
  const geo = useMemo(
    () => ({ page: pageGeometry(0.14), cover: new BoxGeometry(PAGE_W + 0.08, PAGE_H + 0.14, 0.05), spine: new BoxGeometry(0.16, PAGE_H + 0.14, 0.07) }),
    [],
  )
  const mats = useMemo(
    () => ({ page: makePaperMaterial(1), cover: makeShellMaterial(PALETTES.you.a, PALETTES.you.b, PALETTES.you.rim) }),
    [],
  )
  useDispose(geo)
  useDispose(mats)
  useFrame(() => {
    const k = reduced ? 0.12 : Math.min(1, (clock.current % TURN_EVERY_S) / 1.8)
    const eased = k * k * (3 - 2 * k)
    if (turning.current) turning.current.rotation.y = -0.2 - eased * (Math.PI - 0.4)
    mats.page.uniforms.uWritten.value = 1
    mats.page.uniforms.uPixel.value = dpr
    mats.cover.uniforms.uPixel.value = dpr
  })
  const half = (PAGE_W + 0.08) / 2
  return (
    <group rotation={[-0.55, 0, 0.06]}>
      <mesh geometry={geo.spine} material={mats.cover} position={[0, 0, -0.1]} />
      {[1, -1].map((side) => (
        <group key={side} rotation={[0, -0.16 * side, 0]}>
          <mesh geometry={geo.cover} material={mats.cover} position={[half * side, 0, -0.07]} />
          {/* the left page is the right one turned over, so its writing stays the right way round */}
          <mesh geometry={geo.page} material={mats.page} position={[side === 1 ? 0 : -PAGE_W, 0, 0]} />
        </group>
      ))}
      <group ref={turning}>
        <mesh geometry={geo.page} material={mats.page} position={[0, 0, 0.02]} />
      </group>
    </group>
  )
}

export interface KeepsakeSceneProps extends SceneProps {
  what: Keepsake
  control?: RefObject<OrbitControl>
}

function Keepsakes({ what, reduced, active, control }: Omit<KeepsakeSceneProps, 'onLost' | 'dpr'>) {
  const root = useRef<Group>(null)
  const clock = useRef(0)
  useDemandLoop(active, () => (reduced ? 0 : AMBIENT_FPS), control)
  useFrame((_, delta) => {
    if (!reduced) clock.current += Math.min(delta, 0.1)
    const orbit = control?.current?.orbit
    if (!root.current) return
    root.current.rotation.y = (orbit?.yaw ?? 0) + (reduced ? 0 : Math.sin(clock.current * 0.5) * 0.2)
    root.current.rotation.x = orbit?.pitch ?? 0
  })
  const Part = what === 'diya' ? Diya : Book
  return (
    <group ref={root}>
      <Part reduced={reduced} clock={clock} />
    </group>
  )
}

export default function KeepsakeScene({ active, reduced, onLost, dpr = [1, 2], ...rest }: KeepsakeSceneProps) {
  return (
    <Canvas
      dpr={dpr}
      flat
      frameloop={demandFrameloop(active)}
      camera={{ position: [0, 0, 4.4], fov: 35 }}
      gl={{ alpha: true, antialias: true }}
      style={{ pointerEvents: 'none' }}
      aria-hidden="true"
      onCreated={onSceneCreated(onLost)}
    >
      <Keepsakes active={active} reduced={reduced} {...rest} />
    </Canvas>
  )
}
