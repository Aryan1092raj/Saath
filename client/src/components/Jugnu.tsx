import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createJugnu, jugnuCue, jugnuOpen, setJugnuWish, type JugnuEngine, type JugnuWish } from '../lib/jugnu'
import { JUGNU_SVG } from './jugnuArt'
import '../jugnu.css'

export { jugnuCue, jugnuOpen } from '../lib/jugnu'

const ART = { __html: JUGNU_SVG }

/** The firefly itself. Render it once, in App, outside the screens, so it outlives page changes. */
export function Jugnu({ screen, away = false }: { screen: string; away?: boolean }) {
  const host = useRef<HTMLDivElement>(null)
  const engine = useRef<JugnuEngine | null>(null)
  const first = useRef(screen)
  // Before the engine starts, so a page that opens straight into a call never shows it.
  useJugnu(away ? { away } : null)

  useEffect(() => {
    engine.current = createJugnu(host.current!, first.current)
    return () => {
      engine.current?.destroy()
      engine.current = null
    }
  }, [])
  useEffect(() => {
    first.current = screen
    engine.current?.goTo(screen)
  }, [screen])

  return <div className="jugnu" ref={host} aria-hidden="true" dangerouslySetInnerHTML={ART} />
}

/** Tells Jugnu what is going on, for as long as this component is mounted. `null` asks for nothing. */
export function useJugnu(wish: JugnuWish | null): void {
  const [key] = useState(() => Symbol('jugnu'))
  const { mood, target, perch, away } = wish ?? {}
  const on = wish !== null
  useLayoutEffect(() => {
    setJugnuWish(key, on ? { mood, target, perch, away } : null)
  }, [key, on, mood, target, perch, away])
  useLayoutEffect(() => () => setJugnuWish(key, null), [key])
}

/** Once, soon after a picture is on screen, he flies over and touches it. A tap on the way calls him off. */
export function useJugnuVisit(target: string, onScreen: boolean, touch: () => void): void {
  const latest = useRef(touch)
  latest.current = touch
  const been = useRef(false)
  useEffect(() => {
    if (!onScreen || been.current) return
    let tries = 0
    // He may still be arriving with the page, so ask a few times.
    const timer = window.setInterval(() => {
      const typing = document.activeElement?.matches('input, textarea, select') === true
      been.current =
        !typing &&
        jugnuOpen(
          target,
          () => {
            latest.current()
            jugnuCue('happy')
          },
          { idle: true },
        )
      if (been.current || ++tries >= 8) window.clearInterval(timer)
    }, 1500)
    return () => window.clearInterval(timer)
  }, [target, onScreen])
}
