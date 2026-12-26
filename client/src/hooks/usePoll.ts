import { useEffect } from 'react'

/** Runs now and then every `ms`, resting while the tab is hidden. */
export function usePoll(run: () => Promise<void>, ms: number) {
  useEffect(() => {
    let timer: number | undefined
    let alive = true
    const tick = async () => {
      if (!document.hidden) await run()
      if (alive) timer = window.setTimeout(tick, ms)
    }
    void tick()
    return () => {
      alive = false
      window.clearTimeout(timer)
    }
  }, [run, ms])
}
