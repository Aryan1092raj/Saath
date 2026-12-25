import { useCallback, useEffect, useRef, useState } from 'react'

/** 10 ms of silence. */
const SILENCE =
  'data:audio/wav;base64,UklGRsQAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YaAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'

/**
 * One voice clip at a time, started by a tap. `src` may be a function that fetches the clip first.
 * iPhones only allow sound that starts inside the tap, so in that case silence plays at once and
 * the same element, now allowed to play, gets the fetched clip.
 */
export function useTapAudio<K extends string | number>(onProblem: (message: string) => void) {
  const audio = useRef<HTMLAudioElement | null>(null)
  const [playing, setPlaying] = useState<K | null>(null)

  const stop = useCallback(() => {
    audio.current?.pause()
    audio.current = null
    setPlaying(null)
  }, [])

  // Leaving the screen stops the clip, and a clip still being fetched never starts.
  useEffect(
    () => () => {
      audio.current?.pause()
      audio.current = null
    },
    [],
  )

  /** `src` resolves to null when there is nothing to play (it has shown its own error). */
  const play = async (key: K, src: string | (() => Promise<string | null>)) => {
    stop()
    const a = new Audio(typeof src === 'string' ? src : SILENCE)
    audio.current = a
    if (typeof src !== 'string') {
      a.play()?.catch(() => undefined)
      const fetched = await src()
      if (audio.current !== a) return
      if (!fetched) return stop()
      a.src = fetched
    }
    const failed = (message: string) => {
      if (audio.current !== a) return
      stop()
      onProblem(message)
    }
    a.onended = () => audio.current === a && stop()
    a.onerror = () => failed("Couldn't play that. Please try again.")
    setPlaying(key)
    a.play()?.catch((err: unknown) => {
      if ((err as { name?: string } | null)?.name === 'NotAllowedError') failed('Your browser blocked the sound. Tap again to hear it.')
      else failed("Couldn't play that. Please try again.")
    })
  }

  return { playing, play, stop }
}
