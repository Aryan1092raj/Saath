import { lazy, useEffect, useRef, useState } from 'react'
import { useOnScreen, useReducedMotion } from '../three/support'
import { voiceShape } from '../three/turn'
import { Scene3D } from './Scene3D'

const TurnScene = lazy(() => import('../three/TurnScene'))

/** The still picture: the phrase halfway through the ring. */
const FALLBACK = (
  <svg className="turn-fallback" width={600} height={200} viewBox="0 0 600 200" fill="none" strokeLinecap="round" strokeWidth={6}>
    {Array.from({ length: 47 }, (_, i) => {
      const x = (i - 23) * 12
      const h = 3 + voiceShape(x / 75) * 65
      return <path key={x} d={`M${300 + x} ${100 - h}V${100 + h}`} stroke={x < 0 ? 'var(--you)' : 'var(--them)'} />
    })}
    <ellipse cx={300} cy={100} rx={30} ry={86} stroke="var(--you-ink)" strokeWidth={5} />
  </svg>
)

/** One turn as a picture: the same voice goes in as one language and comes out as the other. */
export function TurnDiagram({ sample }: { sample: { text: string; textLang: string; translated: string; translatedLang: string } }) {
  const reduced = useReducedMotion()
  const stage = useRef<HTMLDivElement>(null)
  const active = useOnScreen(stage)
  // Below the fold: three.js and the canvas wait until the diagram is about to scroll in.
  const [near, setNear] = useState(false)
  useEffect(() => {
    if (!stage.current || typeof IntersectionObserver === 'undefined') return
    const io = new IntersectionObserver(
      ([entry]) => {
        if (!entry?.isIntersecting) return
        setNear(true)
        io.disconnect()
      },
      { rootMargin: '200px' },
    )
    io.observe(stage.current)
    return () => io.disconnect()
  }, [])

  return (
    <div className="turn" data-reveal>
      <div className="turn-stage" ref={stage} aria-hidden="true">
        <Scene3D
          flat={!near}
          fallback={FALLBACK}
          render={(onLost, dpr) => <TurnScene active={active} reduced={reduced} dpr={dpr} onLost={onLost} />}
        />
      </div>
      <dl className="turn-labels">
        <div className="you">
          <dt>You say</dt>
          <dd lang={sample.textLang}>{sample.text}</dd>
        </div>
        <div>
          <dt>Translated</dt>
          <dd>English to Tamil</dd>
        </div>
        <div className="them">
          <dt>Nani hears</dt>
          <dd lang={sample.translatedLang}>{sample.translated}</dd>
        </div>
      </dl>
    </div>
  )
}
