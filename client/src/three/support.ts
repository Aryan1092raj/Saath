import { useEffect, useState, type RefObject } from 'react'

let webglCache: boolean | null = null

function isJsdom(): boolean {
  return typeof navigator !== 'undefined' && /jsdom/i.test(navigator.userAgent)
}

/** three.js needs WebGL 2. jsdom (tests) and very old browsers get the CSS fallback. */
export function canUseWebGL(): boolean {
  if (webglCache !== null) return webglCache
  if (typeof window === 'undefined' || typeof document === 'undefined') return (webglCache = false)
  if (isJsdom()) return (webglCache = false)
  try {
    const canvas = document.createElement('canvas')
    const gl = canvas.getContext('webgl2')
    webglCache = !!gl
    gl?.getExtension('WEBGL_lose_context')?.loseContext()
  } catch {
    webglCache = false
  }
  return webglCache
}

/** Mark WebGL as unusable after a crash or lost context, so later views go straight to the fallback. */
export function markWebGLBroken(): void {
  webglCache = false
}

/** Only for tests: forget the cached WebGL answer. */
export function resetWebGLCache(): void {
  webglCache = null
}

export interface DeviceHints {
  /** navigator.hardwareConcurrency */
  cores?: number
  /** navigator.deviceMemory, in GB (Chromium only) */
  memory?: number
  /** navigator.connection.saveData */
  saveData?: boolean
}

export function readDeviceHints(): DeviceHints {
  if (typeof navigator === 'undefined') return {}
  const nav = navigator as Navigator & { deviceMemory?: number; connection?: { saveData?: boolean } }
  return {
    cores: typeof nav.hardwareConcurrency === 'number' && nav.hardwareConcurrency > 0 ? nav.hardwareConcurrency : undefined,
    memory: typeof nav.deviceMemory === 'number' && nav.deviceMemory > 0 ? nav.deviceMemory : undefined,
    saveData: nav.connection?.saveData === true,
  }
}

/**
 * A device we should spare from WebGL: four cores or fewer, 4 GB of memory or
 * less, or Data Saver on. Unknown values never count against the device.
 */
export function isLowEnd(h: DeviceHints = readDeviceHints()): boolean {
  if (h.saveData) return true
  if (h.cores !== undefined && h.cores <= 4) return true
  if (h.memory !== undefined && h.memory <= 4) return true
  return false
}

/**
 * Manual override, for demos and testing on real phones: `?3d=on` or `?3d=off`
 * in the address (remembered), or `localStorage['saath.3d']`.
 */
export function qualityOverride(): 'on' | 'off' | null {
  if (typeof window === 'undefined') return null
  try {
    const q = new URLSearchParams(window.location.search).get('3d')
    if (q === 'on' || q === 'off') {
      window.localStorage.setItem('saath.3d', q)
      return q
    }
    const saved = window.localStorage.getItem('saath.3d')
    return saved === 'on' || saved === 'off' ? saved : null
  } catch {
    return null
  }
}

/**
 * WebGL scenes run only where WebGL works and the device can afford it. `anyDevice`
 * is for the one scene that low-end devices draw too: the call's voice orb.
 */
export function canUse3D(anyDevice = false): boolean {
  const o = qualityOverride()
  if (o === 'off') return false
  if (!canUseWebGL()) return false
  return o === 'on' || anyDevice || !isLowEnd()
}

function query(q: string): MediaQueryList | null {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia(q) : null
}

/** Phones and small tablets: touch-first or narrower than a tablet. */
export function isPhoneLike(): boolean {
  return query('(max-width: 767px)')?.matches === true || query('(pointer: coarse) and (max-width: 1023px)')?.matches === true
}

/** Pixel ratio range for a canvas. */
export const SCENE_DPR: [number, number] = [1, 1.5]

export function prefersReducedMotion(): boolean {
  return query('(prefers-reduced-motion: reduce)')?.matches === true
}

export function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(() => prefersReducedMotion())
  useEffect(() => {
    const mq = query('(prefers-reduced-motion: reduce)')
    if (!mq || typeof mq.addEventListener !== 'function') return
    const on = () => setReduced(mq.matches)
    mq.addEventListener('change', on)
    return () => mq.removeEventListener('change', on)
  }, [])
  return reduced
}

/** True while the tab is visible and the element is on screen; used to pause render loops. */
export function useOnScreen(ref: RefObject<Element | null>): boolean {
  const [pageVisible, setPageVisible] = useState(() => typeof document === 'undefined' || !document.hidden)
  const [inView, setInView] = useState(true)

  useEffect(() => {
    const on = () => setPageVisible(!document.hidden)
    document.addEventListener('visibilitychange', on)
    return () => document.removeEventListener('visibilitychange', on)
  }, [])

  useEffect(() => {
    const el = ref.current
    if (!el || typeof IntersectionObserver === 'undefined') return
    const io = new IntersectionObserver(([entry]) => setInView(entry?.isIntersecting ?? true), { threshold: 0 })
    io.observe(el)
    return () => io.disconnect()
  }, [ref])

  return pageVisible && inView
}
