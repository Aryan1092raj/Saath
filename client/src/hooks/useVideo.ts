import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { api, type Id, type User } from '../lib/api'
import { VideoMesh, type RtcData } from '../lib/videoMesh'
import type { RoomSocket } from '../lib/ws'

const supported = () => typeof RTCPeerConnection !== 'undefined' && !!navigator.mediaDevices?.getUserMedia

/** The camera in a call. It is off until someone turns it on, and nothing here can stop the voices. */
type Facing = 'user' | 'environment'
const picture = (facingMode: ConstrainDOMString): MediaTrackConstraints => ({
  facingMode,
  width: { ideal: 960 },
  height: { ideal: 720 },
  frameRate: { max: 24 },
})

export function useVideo(socket: RefObject<RoomSocket | null>, others: User[], onProblem: (message: string) => void) {
  const [mine, setMine] = useState<MediaStream | null>(null)
  const [theirs, setTheirs] = useState<Record<string, MediaStream>>({})
  const [starting, setStarting] = useState(false)
  const [facing, setFacing] = useState<Facing>('user')
  const [canFlip, setCanFlip] = useState(false)
  const camera = useRef<MediaStream | null>(null)
  const open = useRef(true)
  const mesh = useRef<VideoMesh | null>(null)
  const ready = useRef<Promise<unknown>>(Promise.resolve())
  const everyone = useRef<Id[]>([])
  everyone.current = others.map((o) => o.id)

  const stop = useCallback(() => {
    mesh.current?.stop(everyone.current)
    camera.current?.getTracks().forEach((t) => t.stop())
    camera.current = null
    setMine(null)
    setFacing('user')
  }, [])

  useEffect(() => {
    if (!supported()) return
    open.current = true
    const m = new VideoMesh((to, data) => socket.current?.send({ type: 'rtc', to: Number(to), data }), setTheirs)
    mesh.current = m
    // A connection keeps the servers it was made with, so none is made before the list is here.
    ready.current = Promise.race([
      api.iceServers().then(
        (servers) => {
          m.iceServers = servers
        },
        () => undefined, // same network still works
      ),
      new Promise((done) => window.setTimeout(done, 4000)),
    ])
    // A reload or a closed tab says goodbye first, or the last picture would stay frozen for the others.
    window.addEventListener('pagehide', stop)
    return () => {
      window.removeEventListener('pagehide', stop)
      open.current = false
      stop()
      m.close()
      mesh.current = null
    }
  }, [socket, stop])

  const toggle = useCallback(async () => {
    if (camera.current) {
      stop()
      return
    }
    setStarting(true)
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: picture('user') })
      await ready.current
      if (!open.current) {
        stream.getTracks().forEach((t) => t.stop()) // left the call while the browser was asking
        return
      }
      camera.current = stream
      stream.getVideoTracks().forEach((t) => (t.onended = stop)) // unplugged, or permission taken back
      setMine(stream)
      mesh.current?.start(stream, everyone.current)
      // Phones list every camera only after permission. A computer's second camera has no front or back.
      void navigator.mediaDevices.enumerateDevices().then(
        (all) =>
          setCanFlip(matchMedia('(pointer: coarse)').matches && all.filter((d) => d.kind === 'videoinput').length > 1),
        () => undefined,
      )
    } catch (err) {
      const name = err instanceof DOMException ? err.name : ''
      onProblem(
        name === 'NotAllowedError'
          ? 'The camera is blocked. Allow it in your browser settings to show your picture.'
          : name === 'NotFoundError'
            ? 'No camera was found on this device.'
            : "The camera couldn't start. Another app may be using it.",
      )
    } finally {
      setStarting(false)
    }
  }, [onProblem, stop])

  const flip = useCallback(async () => {
    const old = camera.current
    if (!old) return
    setStarting(true)
    old.getTracks().forEach((t) => t.stop()) // many phones open only one camera at a time
    const show = async (side: Facing, mode: ConstrainDOMString) => {
      const stream = await navigator.mediaDevices.getUserMedia({ video: picture(mode) })
      if (!open.current || camera.current !== old) {
        stream.getTracks().forEach((t) => t.stop()) // left the call, or turned video off
        return
      }
      camera.current = stream
      stream.getVideoTracks().forEach((t) => (t.onended = stop))
      setMine(stream)
      setFacing(side)
      await mesh.current?.swap(stream)
    }
    const next: Facing = facing === 'user' ? 'environment' : 'user'
    try {
      await show(next, { exact: next })
    } catch {
      try {
        await show(facing, facing)
        onProblem("This phone couldn't open its other camera.")
      } catch {
        stop()
        onProblem('The camera stopped. Turn video on again.')
      }
    } finally {
      setStarting(false)
    }
  }, [facing, onProblem, stop])

  const arrived = useCallback((id: Id) => mesh.current?.hello(id), [])
  const gone = useCallback((id: Id) => mesh.current?.drop(id), [])
  const handle = useCallback((id: Id, data: RtcData) => void ready.current.then(() => mesh.current?.handle(id, data)), [])

  return useMemo(
    () => ({ supported: supported(), mine, theirs, starting, facing, canFlip, toggle, flip, stop, arrived, gone, handle }),
    [mine, theirs, starting, facing, canFlip, toggle, flip, stop, arrived, gone, handle],
  )
}
