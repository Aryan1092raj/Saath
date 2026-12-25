import { useLayoutEffect, useMemo, useRef } from 'react'
import { Canvas, useFrame, useThree } from '@react-three/fiber'
import { Color, Object3D, type InstancedMesh, type Mesh } from 'three'
import { onSceneCreated, type SceneProps } from './canvas'
import { AMBIENT_FPS, demandFrameloop, useDemandLoop } from './demand'
import { PALETTES } from './shaders'
import { PHRASE, phraseAt, voiceShape } from './turn'

/** Long enough to run off both edges of the widest card. */
const COLS = 151
const ROWS = 3
const STEP = 0.13
const HALF = ((COLS - 1) / 2) * STEP

/** Bars of one voice moving through a ring: orange (your language) before it, amber (theirs) after. */
function Turn({ active, reduced }: { active: boolean; reduced: boolean }) {
  useDemandLoop(active, () => (reduced ? 0 : AMBIENT_FPS))
  const bars = useRef<InstancedMesh>(null)
  const ring = useRef<Mesh>(null)
  const time = useRef(0)
  const at = useMemo(() => new Object3D(), [])
  // The phrase starts and ends its trip just past the card's edges, at any width.
  const reach = useThree((s) => s.viewport.width / 2 + PHRASE)

  useLayoutEffect(() => {
    const mesh = bars.current
    if (!mesh) return
    const you = new Color(PALETTES.you.a)
    const them = new Color(PALETTES.them.b)
    for (let i = 0; i < COLS * ROWS; i++) mesh.setColorAt(i, (i % COLS) * STEP < HALF ? you : them)
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true
  }, [])

  useFrame((_, dt) => {
    const mesh = bars.current
    if (!mesh) return
    if (!reduced) time.current += Math.min(dt, 0.1)
    // The still frame shows the phrase halfway through the ring.
    const middle = reduced ? 0 : phraseAt(time.current, reach)
    for (let i = 0; i < COLS * ROWS; i++) {
      const x = (i % COLS) * STEP - HALF
      const row = Math.floor(i / COLS) - 1
      const loud = voiceShape(x - middle - Math.abs(row) * 0.12)
      at.position.set(x, 0, row * 0.34)
      at.scale.set(1, 0.07 + loud * (row === 0 ? 1.5 : 0.8), 1)
      at.updateMatrix()
      mesh.setMatrixAt(i, at.matrix)
    }
    mesh.instanceMatrix.needsUpdate = true
    ring.current?.scale.setScalar(1 + 0.08 * voiceShape(-middle))
  })

  return (
    <group rotation={[0.22, -0.14, 0]}>
      <instancedMesh ref={bars} args={[undefined, undefined, COLS * ROWS]} frustumCulled={false}>
        <capsuleGeometry args={[0.038, 1, 3, 8]} />
        <meshStandardMaterial roughness={0.45} />
      </instancedMesh>
      <mesh ref={ring} rotation={[0, Math.PI / 2 - 0.32, 0]}>
        <torusGeometry args={[1.12, 0.045, 10, 64]} />
        <meshStandardMaterial color={PALETTES.you.b} roughness={0.35} />
      </mesh>
    </group>
  )
}

export default function TurnScene({ active, reduced, onLost, dpr = [1, 2] }: SceneProps) {
  return (
    <Canvas
      dpr={dpr}
      flat
      frameloop={demandFrameloop(active)}
      camera={{ position: [0, 0, 5.2], fov: 34 }}
      gl={{ alpha: true, antialias: true }}
      style={{ pointerEvents: 'none' }}
      aria-hidden="true"
      onCreated={onSceneCreated(onLost)}
    >
      <ambientLight intensity={1.7} />
      <directionalLight position={[2, 4, 5]} intensity={2} />
      <Turn active={active} reduced={reduced} />
    </Canvas>
  )
}
