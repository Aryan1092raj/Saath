// @vitest-environment jsdom
import '../test/failOnConsole'
import { act, lazy } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const use3D = vi.hoisted(() => ({ on: true }))
vi.mock('../three/support', async (orig) => ({
  ...(await orig<typeof import('../three/support')>()),
  canUse3D: () => use3D.on,
}))

import { Scene3D } from './Scene3D'
import { SceneLoading } from './SceneLoading'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

// A scene chunk that never finishes loading.
const Pending = lazy(() => new Promise<{ default: () => null }>(() => undefined))

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  window.matchMedia = vi.fn().mockReturnValue({ matches: false }) as unknown as typeof window.matchMedia
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  use3D.on = true
})

const scene = (flat = false) => (
  <Scene3D fallback={<i className="fb" />} loading={<SceneLoading />} flat={flat} render={() => <Pending />} />
)

describe('scene loading', () => {
  it('shows the fallback with the pulsing dot while the chunk loads', async () => {
    await act(async () => root.render(scene()))
    expect(container.querySelector('.fb')).not.toBeNull()
    expect(container.querySelector('.scene-loading')?.getAttribute('aria-hidden')).toBe('true')
  })

  it('skips the dot and the chunk on low-end or flat screens', async () => {
    use3D.on = false
    await act(async () => root.render(scene()))
    expect(container.querySelector('.fb')).not.toBeNull()
    expect(container.querySelector('.scene-loading')).toBeNull()
    use3D.on = true
    await act(async () => root.render(<div>{scene(true)}</div>))
    expect(container.querySelector('.scene-loading')).toBeNull()
  })
})
