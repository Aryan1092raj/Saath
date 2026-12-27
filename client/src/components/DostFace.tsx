import { useEffect, useId, useMemo, useRef, useSyncExternalStore } from 'react'
import { frameLoop, type FrameTask } from '../hooks/frameLoop'
import { createMouth, type DostMood } from '../lib/dostVoice'
import { dostArt } from './dostArt'
import '../dost-face.css'

const watchNetwork = (cb: () => void) => {
  window.addEventListener('online', cb)
  window.addEventListener('offline', cb)
  return () => {
    window.removeEventListener('online', cb)
    window.removeEventListener('offline', cb)
  }
}
const offline = () => navigator.onLine === false

/**
 * Dost's picture: a round friend in headphones. With `getLevel` the mouth, headphones and glow follow the
 * voice that is playing, and `mood` is the look between words.
 */
export function DostFace({ getLevel, mood }: { getLevel?: () => number; mood?: DostMood }) {
  const svg = useRef<SVGSVGElement>(null)
  const latest = useRef(getLevel)
  const id = useId().replace(/\W/g, '')
  const art = useMemo(() => ({ __html: dostArt(id) }), [id])
  const asleep = useSyncExternalStore(watchNetwork, offline, () => false)
  const live = !!getLevel

  useEffect(() => {
    latest.current = getLevel
  })

  useEffect(() => {
    const el = svg.current
    if (!live || !el) return
    const mouth = createMouth()
    let shown = ''
    const draw: FrameTask = (dt, now) => {
      const { level, talking } = mouth.step(latest.current?.() ?? 0, dt, now)
      const next = level.toFixed(2)
      if (next !== shown) el.style.setProperty('--level', (shown = next))
      if (talking !== el.hasAttribute('data-talk')) el.toggleAttribute('data-talk', talking)
      return true
    }
    frameLoop().add(draw)
    return () => {
      frameLoop().remove(draw)
      el.style.removeProperty('--level')
      el.removeAttribute('data-talk')
    }
  }, [live])

  return (
    <svg
      ref={svg}
      className="dost-face df"
      data-mood={live && mood === 'talking' ? 'idle' : (mood ?? (asleep ? 'resting' : 'idle'))}
      viewBox="0 0 240 240"
      aria-hidden="true"
      dangerouslySetInnerHTML={art}
    />
  )
}
