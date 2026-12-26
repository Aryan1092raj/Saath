import { useEffect, useRef } from 'react'
import type { User } from '../lib/api'
import { NILA, NilaFace } from './Nila'
import '../video.css'

function Tile({ stream, name, mirror = false }: { stream: MediaStream; name: string; mirror?: boolean }) {
  const ref = useRef<HTMLVideoElement>(null)
  useEffect(() => {
    if (ref.current) ref.current.srcObject = stream
  }, [stream])
  return (
    <figure className={`video-tile${mirror ? ' mine' : ''}`}>
      <video ref={ref} autoPlay playsInline muted aria-label={mirror ? 'Your camera' : `${name}'s camera`} />
      <figcaption>{name}</figcaption>
    </figure>
  )
}

/** The pictures of everyone whose camera is on, and Nila when she is here. Nothing at all when there are none. */
export function VideoStage({
  mine,
  theirs,
  people,
  getLevel,
}: {
  mine: MediaStream | null
  theirs: Record<string, MediaStream>
  people: User[]
  /** How loud the voice now playing is, 0 to 1. */
  getLevel: () => number
}) {
  const shown = people.filter((p) => theirs[String(p.id)])
  const nila = people.find((p) => p.name === NILA)
  const count = shown.length + (mine ? 1 : 0) + (nila ? 1 : 0)
  if (count === 0) return null
  return (
    <div className="video-stage" data-count={count}>
      {nila && (
        <figure className="video-tile nila">
          <NilaFace getLevel={getLevel} />
          <figcaption>{nila.name}</figcaption>
        </figure>
      )}
      {shown.map((p) => (
        <Tile key={String(p.id)} stream={theirs[String(p.id)]} name={p.name} />
      ))}
      {mine && <Tile stream={mine} name="You" mirror />}
    </div>
  )
}
