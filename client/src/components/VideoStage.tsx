import { useEffect, useRef } from 'react'
import type { User } from '../lib/api'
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

/** The pictures of everyone whose camera is on. Nothing at all when every camera is off. */
export function VideoStage({
  mine,
  theirs,
  people,
}: {
  mine: MediaStream | null
  theirs: Record<string, MediaStream>
  people: User[]
}) {
  const shown = people.filter((p) => theirs[String(p.id)])
  if (!mine && shown.length === 0) return null
  return (
    <div className="video-stage" data-count={shown.length + (mine ? 1 : 0)}>
      {shown.map((p) => (
        <Tile key={String(p.id)} stream={theirs[String(p.id)]} name={p.name} />
      ))}
      {mine && <Tile stream={mine} name="You" mirror />}
    </div>
  )
}
