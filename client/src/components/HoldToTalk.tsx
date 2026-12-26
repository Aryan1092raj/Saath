import { useCallback, useEffect, useRef, useState } from 'react'
import { MAX_TURN_SECONDS, MIN_TURN_SECONDS, type Recorder, type Recording } from '../audio/recorder'
import { MicIcon } from './Icons'
import { ProgressRing } from './ProgressRing'

type Phase = 'idle' | 'starting' | 'recording'

interface Props {
  recorder: Recorder
  disabled?: boolean
  label: string
  onRecorded: (rec: Recording) => void
  onTooShort: () => void
  onError: (err: unknown) => void
  onPhase?: (recording: boolean) => void
  /** Mic level (0..1) while recording, for visuals. */
  onLevel?: (level: number) => void
  /** "orb": a see-through button that sits over the 3D voice orb. */
  variant?: 'solid' | 'orb'
}

const SIZE = 124
/** A press shorter than this is a tap: recording goes on until the next tap. */
const TAP_MS = 500

function buzz(pattern: number | number[]) {
  try {
    navigator.vibrate?.(pattern)
  } catch {
    /* not supported */
  }
}

function isTypingTarget(el: EventTarget | null): boolean {
  const node = el as HTMLElement | null
  if (!node) return false
  const tag = node.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || node.isContentEditable
}

/** Controls whose own Space press must keep working (buttons, links, switches, tabs…). */
const OWN_SPACE = 'button, a[href], summary, select, [role="button"], [role="switch"], [role="tab"], [role="checkbox"], [role="menuitem"], [role="radio"]'

/**
 * Space means "hold to talk" only when it isn't meant for something else: not while typing,
 * not on another focused control, not while this button is hidden (a page open over the
 * screen) and not while a dialog that doesn't hold this button is open.
 */
export function spaceIsForTalk(target: EventTarget | null, talkButton: HTMLElement | null): boolean {
  if (!talkButton || talkButton.closest('[hidden]')) return false
  if (isTypingTarget(target)) return false
  const el = target instanceof Element ? target : null
  if (el && el !== talkButton && el.closest(OWN_SPACE)) return false
  const dialog = document.querySelector('[aria-modal="true"]')
  if (dialog && !dialog.contains(talkButton)) return false
  return true
}

/**
 * Tap to record and tap again to send, or hold and release to send (pointer or spacebar).
 * Auto-stops at 29.5 s so the clip stays under the 30 s speech-to-text limit.
 */
export function HoldToTalk({
  recorder,
  disabled,
  label,
  onRecorded,
  onTooShort,
  onError,
  onPhase,
  onLevel,
  variant = 'solid',
}: Props) {
  const [phase, setPhase] = useState<Phase>('idle')
  const [elapsed, setElapsed] = useState(0)
  const [level, setLevel] = useState(0)
  const phaseRef = useRef<Phase>('idle')
  const releaseEarly = useRef(false)
  const startedAt = useRef(0)
  const raf = useRef<number | null>(null)
  const btnRef = useRef<HTMLButtonElement>(null)
  // A quick tap keeps recording (latched) until the next press. Holding records until release.
  const latched = useRef(false)
  const pressing = useRef(false)
  const pressedAt = useRef(0)
  // True while a Space press that started a recording is held down.
  const spaceHeld = useRef(false)
  const onLevelRef = useRef(onLevel)
  onLevelRef.current = onLevel

  const setP = useCallback(
    (p: Phase) => {
      phaseRef.current = p
      setPhase(p)
      onPhase?.(p === 'recording')
    },
    [onPhase],
  )

  useEffect(() => {
    recorder.onLevel = (l) => {
      setLevel(l)
      onLevelRef.current?.(l)
    }
    return () => {
      recorder.onLevel = null
    }
  }, [recorder])

  const finish = useCallback(async () => {
    latched.current = false
    if (phaseRef.current === 'starting') {
      releaseEarly.current = true
      return
    }
    if (phaseRef.current !== 'recording') return
    if (raf.current !== null) cancelAnimationFrame(raf.current)
    raf.current = null
    setP('idle')
    setElapsed(0)
    try {
      const rec = await recorder.stop()
      if (!rec || rec.seconds < MIN_TURN_SECONDS) onTooShort()
      else {
        buzz([8, 40, 8])
        onRecorded(rec)
      }
    } catch (err) {
      onError(err)
    }
  }, [recorder, onRecorded, onTooShort, onError, setP])

  const tick = useCallback(() => {
    const s = (performance.now() - startedAt.current) / 1000
    setElapsed(s)
    if (s >= MAX_TURN_SECONDS) {
      void finish()
      return
    }
    raf.current = requestAnimationFrame(tick)
  }, [finish])

  const begin = useCallback(async () => {
    if (disabled || phaseRef.current !== 'idle') return
    releaseEarly.current = false
    setP('starting')
    try {
      await recorder.start()
    } catch (err) {
      latched.current = false
      setP('idle')
      onError(err)
      return
    }
    if (releaseEarly.current) {
      recorder.cancel()
      setP('idle')
      onTooShort()
      return
    }
    startedAt.current = performance.now()
    buzz(12)
    setP('recording')
    raf.current = requestAnimationFrame(tick)
  }, [disabled, recorder, onError, onTooShort, setP, tick])

  const press = useCallback(() => {
    if (latched.current) {
      void finish()
      return
    }
    pressing.current = true
    pressedAt.current = performance.now()
    void begin()
  }, [begin, finish])

  const release = useCallback(() => {
    if (!pressing.current) return
    pressing.current = false
    if (phaseRef.current === 'idle') return
    if (performance.now() - pressedAt.current < TAP_MS) latched.current = true
    else void finish()
  }, [finish])

  // The button can be switched off mid-turn (Live, end of call): don't leave the mic on.
  useEffect(() => {
    if (disabled) void finish()
  }, [disabled, finish])

  // Spacebar on desktop.
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (e.code !== 'Space') return
      if (spaceHeld.current) {
        e.preventDefault() // key repeat while talking
        return
      }
      if (e.repeat || disabled || !spaceIsForTalk(e.target, btnRef.current)) return
      e.preventDefault()
      spaceHeld.current = true
      press()
    }
    const up = (e: KeyboardEvent) => {
      if (e.code !== 'Space' || !spaceHeld.current) return
      spaceHeld.current = false
      e.preventDefault()
      release()
    }
    window.addEventListener('keydown', down)
    window.addEventListener('keyup', up)
    return () => {
      window.removeEventListener('keydown', down)
      window.removeEventListener('keyup', up)
    }
  }, [press, release, disabled])

  // Release if the tab is hidden mid-recording.
  useEffect(() => {
    const onHide = () => {
      if (document.hidden) void finish()
    }
    document.addEventListener('visibilitychange', onHide)
    return () => document.removeEventListener('visibilitychange', onHide)
  }, [finish])

  useEffect(
    () => () => {
      if (raf.current !== null) cancelAnimationFrame(raf.current)
    },
    [],
  )

  const recording = phase === 'recording'
  const remaining = Math.max(0, MAX_TURN_SECONDS - elapsed)

  return (
    <div
      className={`talk talk-${variant}${recording ? ' recording' : ''}${phase === 'starting' ? ' starting' : ''}`}
      style={{ ['--level' as string]: String(1 + level * 0.55) }}
    >
      <span className="glow" />
      <button
        ref={btnRef}
        type="button"
        className="talk-btn"
        disabled={disabled}
        aria-pressed={recording}
        aria-label={label}
        onPointerDown={(e) => {
          if (e.button !== 0) return
          e.currentTarget.setPointerCapture(e.pointerId)
          press()
        }}
        onPointerUp={release}
        onPointerCancel={() => {
          pressing.current = false
          void finish()
        }}
        onLostPointerCapture={release}
        onContextMenu={(e) => e.preventDefault()}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.repeat) press()
        }}
        onKeyUp={(e) => {
          if (e.key === 'Enter') release()
        }}
      >
        <MicIcon />
      </button>
      {recording && <ProgressRing size={SIZE} stroke={6} progress={elapsed / MAX_TURN_SECONDS} warn={remaining < 5} />}
      <span className="sr-only" aria-live="polite">
        {recording ? 'Recording' : ''}
      </span>
      {recording && (
        <span className={`talk-time mono${remaining < 5 ? ' warn' : ''}`}>
          {elapsed.toFixed(1)} s · {Math.ceil(remaining)} s left
        </span>
      )}
    </div>
  )
}
