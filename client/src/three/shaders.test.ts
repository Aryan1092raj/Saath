// @vitest-environment jsdom
import '../test/failOnConsole'
import { describe, expect, it } from 'vitest'
import { Color } from 'three'
import { HALFTONE_FRAGMENT, NOISE, PALETTES, POINT_FRAGMENT, makeHaloMaterial, makeOrbMaterial } from './shaders'

function balanced(src: string): boolean {
  const pairs: Record<string, string> = { ')': '(', '}': '{', ']': '[' }
  const stack: string[] = []
  for (const ch of src) {
    if (ch === '(' || ch === '{' || ch === '[') stack.push(ch)
    else if (ch in pairs && stack.pop() !== pairs[ch]) return false
  }
  return stack.length === 0
}

describe('orb shaders', () => {
  it('builds the orb material with the uniforms the scenes drive', () => {
    const m = makeOrbMaterial()
    for (const k of ['uTime', 'uLevel', 'uAmp', 'uColorA', 'uColorB', 'uRim']) expect(m.uniforms).toHaveProperty(k)
    expect(m.uniforms.uColorA.value).toBeInstanceOf(Color)
    expect(m.vertexShader).toContain('void main()')
    expect(m.fragmentShader).toContain('#include <colorspace_fragment>')
    m.dispose()
  })

  it('has balanced brackets in every shader source', () => {
    const halo = makeHaloMaterial(new Color('#fff'))
    const orb = makeOrbMaterial()
    for (const src of [NOISE, POINT_FRAGMENT, HALFTONE_FRAGMENT, halo.vertexShader, halo.fragmentShader, orb.vertexShader, orb.fragmentShader])
      expect(balanced(src)).toBe(true)
  })

  it('keeps distinct colours for you and them', () => {
    expect(PALETTES.you.a).not.toBe(PALETTES.them.a)
    expect(PALETTES.you.b).not.toBe(PALETTES.them.b)
  })
})
