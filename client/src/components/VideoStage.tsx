import { useEffect, useRef } from 'react'
import type { User } from '../lib/api'
import type { DostMood } from '../lib/dostVoice'
import { DOST, DostFace } from './Dost'
import '../video.css'

function Tile({ stream, name, mine = false, back = false }: { stream: MediaStream; name: string; mine?: boolean; back?: boolean }) {
  const ref = useRef<HTMLVideoElement>(null)
  useEffect(() => {
    if (ref.current) ref.current.srcObject = stream
  }, [stream])
  return (
    <figure className={`video-tile${mine ? ' mine' : ''}${back ? ' back' : ''}`}>
      <video ref={ref} autoPlay playsInline muted aria-label={mine ? 'Your camera' : `${name}'s camera`} />
      <figcaption>{name}</figcaption>
    </figure>
  )
}

/** The pictures of everyone whose camera is on, and Dost when she is here. Nothing at all when there are none. */
export function VideoStage({
  mine,
  back = false,
  theirs,
  people,
  getLevel,
  dostMood,
}: {
  mine: MediaStream | null
  /** Your picture comes from the back camera, so it isn't mirrored. */
  back?: boolean
  theirs: Record<string, MediaStream>
  people: User[]
  /** How loud the voice now playing is, 0 to 1. */
  getLevel: () => number
  /** What Dost is doing, so its mouth moves only for its own words. */
  dostMood?: DostMood
}) {
  const shown = people.filter((p) => theirs[String(p.id)])
  const dost = people.find((p) => p.name === DOST)
  const count = shown.length + (mine ? 1 : 0) + (dost ? 1 : 0)
  if (count === 0) return null
  return (
    <div className="video-stage" data-count={count}>
      {dost && (
        <figure className="video-tile dost">
          <DostFace getLevel={!dostMood || dostMood === 'talking' ? getLevel : undefined} mood={dostMood} />
          <figcaption>{dost.name}</figcaption>
        </figure>
      )}
      {shown.map((p) => (
        <Tile key={String(p.id)} stream={theirs[String(p.id)]} name={p.name} />
      ))}
      {mine && <Tile stream={mine} name="You" mine back={back} />}
    </div>
  )
}
