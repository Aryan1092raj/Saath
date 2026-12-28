import { useCallback, useEffect, useRef, useState } from 'react'
import { MicError, Recorder, type Recording } from '../audio/recorder'
import { api, describeError, type User } from '../lib/api'
import { VOICE_SCRIPTS, htmlLang } from '../lib/languages'
import { Notice } from '../components/Notice'
import { ProgressRing } from '../components/ProgressRing'
import { VoiceCheck } from '../components/VoiceCheck'
import { VoicePrint } from '../components/VoicePrint'
import { CheckIcon, MicIcon, PlayIcon, RedoIcon, StopIcon } from '../components/Icons'

const CLIP_SECONDS = 12
const MIN_CLIP_SECONDS = 10

type Phase = 'ready' | 'countdown' | 'recording' | 'review' | 'uploading'

export function VoiceSetup({
  user,
  onDone,
  onSkip,
  redo = false,
}: {
  user: User
  onDone: (voiceId: string) => void
  onSkip: () => void
  redo?: boolean
}) {
  const recorder = useRef<Recorder | null>(null)
  const [phase, setPhase] = useState<Phase>('ready')
  const [count, setCount] = useState(3)
  const [elapsed, setElapsed] = useState(0)
  const [take, setTake] = useState<Recording | null>(null)
  const [takeUrl, setTakeUrl] = useState<string | null>(null)
  const [consent, setConsent] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [playing, setPlaying] = useState(false)
  const audio = useRef<HTMLAudioElement | null>(null)
  const timers = useRef<number[]>([])
  const level = useRef(0)
  const mounted = useRef(true)
  const getLevel = useCallback(() => level.current, [])

  const clearTimers = () => {
    timers.current.forEach((t) => clearInterval(t))
    timers.current = []
  }

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      clearTimers()
      recorder.current?.close()
      audio.current?.pause()
    }
  }, [])

  useEffect(() => {
    if (!takeUrl) return
    return () => URL.revokeObjectURL(takeUrl)
  }, [takeUrl])

  const stopRecording = async () => {
    clearTimers()
    const rec = await recorder.current?.stop()
    recorder.current?.close()
    recorder.current = null
    if (!rec || rec.seconds < MIN_CLIP_SECONDS) {
      setPhase('ready')
      setError(`We need at least ${MIN_CLIP_SECONDS} seconds of your voice. Read the whole passage and try again.`)
      return
    }
    setTake(rec)
    setTakeUrl(URL.createObjectURL(rec.blob))
    setPhase('review')
  }

  const startFlow = async () => {
    setError(null)
    setTake(null)
    setTakeUrl(null)
    const r = new Recorder()
    r.onLevel = (l) => {
      level.current = l
    }
    try {
      await r.open() // ask for the mic before the countdown
    } catch (err) {
      if (mounted.current) setError(err instanceof MicError ? err.message : describeError(err))
      return
    }
    // Left the screen while the browser asked for the microphone: let it go again.
    if (!mounted.current) {
      r.close()
      return
    }
    recorder.current = r
    setPhase('countdown')
    setCount(3)
    let c = 3
    const cd = window.setInterval(async () => {
      c -= 1
      if (c > 0) {
        setCount(c)
        return
      }
      clearInterval(cd)
      try {
        await r.start()
      } catch (err) {
        if (!mounted.current) return
        setPhase('ready')
        setError(describeError(err))
        return
      }
      if (!mounted.current) return
      const t0 = performance.now()
      setElapsed(0)
      setPhase('recording')
      const tick = window.setInterval(() => {
        const s = (performance.now() - t0) / 1000
        setElapsed(s)
        if (s >= CLIP_SECONDS) void stopRecording()
      }, 100)
      timers.current.push(tick)
    }, 1000)
    timers.current.push(cd)
  }

  const togglePlay = () => {
    if (!takeUrl) return
    if (!audio.current) {
      audio.current = new Audio()
      audio.current.onended = () => setPlaying(false)
    }
    if (playing) {
      audio.current.pause()
      setPlaying(false)
      return
    }
    audio.current.src = takeUrl
    void audio.current.play().then(
      () => setPlaying(true),
      () => setPlaying(false),
    )
  }

  const upload = async () => {
    if (!take || !consent) return
    setPhase('uploading')
    setError(null)
    try {
      const { voice_id } = await api.uploadVoice(user.id, take.blob, consent)
      onDone(voice_id)
    } catch (err) {
      setPhase('review')
      setError(describeError(err))
    }
  }

  const script = VOICE_SCRIPTS[user.language]

  return (
    <div className="voice">
      <header className="page-head">
        <p className="eyebrow rise">{redo ? 'Re-record your voice' : 'Last step · your voice'}</p>
        <h1 className="display rise" style={{ ['--d' as string]: '0.04s' }}>
          So they hear{' '}
          <em className="shimmer" data-text="you">
            you
          </em>
          , not a robot.
        </h1>
        <p className="lede rise" style={{ ['--d' as string]: '0.08s' }}>
          Read the lines below for about {CLIP_SECONDS} seconds. Saath uses it to speak your words in your family's
          language, in your voice. Only on your own calls.
        </p>
      </header>

      {error && <Notice onClose={() => setError(null)}>{error}</Notice>}

      <div className="voice-grid">
        <div className="card script-card rise" style={{ ['--d' as string]: '0.1s' }}>
          <div className="card-title">
            <span className="idx mono">01</span>
            <h2 className="h2">Read this aloud</h2>
            <span className="spacer" />
            <span className="faint mono">~{CLIP_SECONDS} s</span>
          </div>
          <p className="faint">Or just talk about your day.</p>
          <p className="script" lang={htmlLang(user.language)}>
            {script}
          </p>
        </div>

        <div className="card recorder-card rise" style={{ ['--d' as string]: '0.14s' }}>
          <div className="card-title">
            <span className="idx mono">02</span>
            <h2 className="h2">Record</h2>
          </div>
          <div className="recorder-stage">
            {/* One voiceprint for the whole flow: a faint ring, then your voice drawing it, then the finished shape. */}
            <div className={`ring-wrap print-wrap${phase === 'review' || phase === 'uploading' ? ' done' : ''}`}>
              <VoicePrint
                state={phase === 'recording' ? 'recording' : phase === 'review' || phase === 'uploading' ? 'done' : 'idle'}
                progress={phase === 'recording' ? elapsed / CLIP_SECONDS : 0}
                getLevel={getLevel}
              />
              {(phase === 'ready' || phase === 'countdown' || phase === 'recording') && (
                <ProgressRing size={164} stroke={8} progress={phase === 'recording' ? elapsed / CLIP_SECONDS : 0} />
              )}
              {phase === 'ready' && (
                <button
                  type="button"
                  className="talk-btn"
                  onClick={startFlow}
                  aria-label="Start recording my voice sample"
                >
                  <MicIcon />
                </button>
              )}
              {phase === 'countdown' && (
                <span className="ring-center" aria-live="assertive">
                  {count}
                </span>
              )}
              {phase === 'recording' && (
                <span className="ring-center" aria-live="off">
                  {Math.max(0, Math.ceil(CLIP_SECONDS - elapsed))}
                </span>
              )}
            </div>
            {phase === 'ready' && <p className="recorder-hint muted">Tap the mic, then start reading after 3</p>}
            {phase === 'countdown' && <p className="recorder-hint muted">Get ready…</p>}
            {phase === 'recording' && (
              <p className="recorder-hint live" aria-live="polite">
                Recording · keep reading
              </p>
            )}

            {(phase === 'review' || phase === 'uploading') && take && (
              <div className="stack review">
                <div className="row">
                  <button type="button" className="btn btn-ink" onClick={togglePlay}>
                    {playing ? <StopIcon /> : <PlayIcon />} {playing ? 'Stop' : 'Listen back'}
                  </button>
                  <span className="faint mono">{take.seconds.toFixed(1)} s recorded</span>
                  <span className="spacer" />
                  <button
                    type="button"
                    className="icon-btn"
                    onClick={() => {
                      audio.current?.pause()
                      setPlaying(false)
                      setPhase('ready')
                      setConsent(false)
                    }}
                    aria-label="Record again"
                    disabled={phase === 'uploading'}
                  >
                    <RedoIcon />
                  </button>
                </div>

                <label className="check">
                  <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} required />
                  <span>
                    <strong>This is my voice and I agree to it being cloned for my own calls.</strong>
                    <br />
                    <span className="faint">You can re-record it any time from the home screen.</span>
                  </span>
                </label>

                <button
                  type="button"
                  className="btn btn-primary btn-block"
                  disabled={!consent || phase === 'uploading'}
                  onClick={upload}
                >
                  {phase === 'uploading' ? 'Saving your voice…' : 'Save my voice'} {phase !== 'uploading' && <CheckIcon />}
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      <div className="actions-row">
        <button type="button" className="btn btn-ghost" onClick={onSkip} disabled={phase === 'uploading'}>
          {redo ? 'Cancel' : 'Skip, use a standard voice'}
        </button>
      </div>

      {redo && <VoiceCheck />}
    </div>
  )
}
