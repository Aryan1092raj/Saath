import { useEffect, useId, useRef, useState } from 'react'
import { describeError } from '../lib/api'
import { dostLiveApi } from '../lib/dostLiveApi'
import { followVoice } from '../lib/dostVoice'
import { htmlLang, langInfo } from '../lib/languages'
import { authInit } from '../lib/session'
import { DostFace } from './Dost'
import { PhoneOffIcon } from './Icons'

interface Line {
  id: number
  role: 'user' | 'dost'
  text: string
  translation?: string | null
}

const clock = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`

/** A hands-free call with Dost: you talk, Dost answers, and both are written down as you go. */
export function DostLive({ lang, onClose }: { lang: string; onClose: () => void }) {
  const titleId = useId()
  const [state, setState] = useState<'connecting' | 'live' | 'ended'>('connecting')
  const [error, setError] = useState<string | null>(null)
  const [crisis, setCrisis] = useState<string | null>(null)
  const [lines, setLines] = useState<Line[]>([])
  const [seconds, setSeconds] = useState(0)
  const button = useRef<HTMLButtonElement>(null)
  const log = useRef<HTMLDivElement>(null)
  const voice = useRef<() => number>(() => 0)

  useEffect(() => {
    let alive = true
    let nextId = 0
    let stop = () => {}
    const heard = (role: Line['role'], text: string) => {
      const said = text.trim()
      if (!alive || !said) return
      const id = nextId++
      setLines((all) => {
        // Someone who goes on after a short pause is sent again from the start, so the longer line wins.
        const last = all.at(-1)
        const again = last?.role === role && said.startsWith(last.text.replace(/[\s.,!?।]+$/, ''))
        return [...(again ? all.slice(0, -1) : all), { id, role, text: said }]
      })
      dostLiveApi.check(role, said).then(
        (r) => {
          if (!alive) return
          if (r.crisis) setCrisis(r.crisis)
          if (r.translation) setLines((all) => all.map((l) => (l.id === id ? { ...l, translation: r.translation } : l)))
        },
        () => {}, // the caption is already on screen, and Dost has its own safety rules
      )
    }
    const connect = async () => {
      const sdk = await import('@sarvam/voice-agents-sdk/browser')
      if (!alive) return
      const audio = new sdk.BrowserAudioInterface()
      voice.current = followVoice(audio)
      const agent = new sdk.ConversationAgent({
        // Our server adds the real key, agent and person; see backend/app/routes/dost_live.py.
        apiKey: 'on-the-server',
        baseUrl: `${window.location.origin}/api/dost-live/`,
        customHeaders: authInit().headers as Record<string, string>,
        platform: 'browser',
        config: {
          org_id: 'saath',
          workspace_id: 'saath',
          app_id: 'dost',
          user_identifier_type: 'custom',
          user_identifier: 'saath',
          interaction_type: sdk.InteractionType.CALL,
          input_sample_rate: 16000,
          output_sample_rate: 16000,
          initial_language_name: langInfo(lang)?.english as never,
        },
        audioInterface: audio,
        transcriptCallback: async ({ role, content }) => heard(role === 'user' ? 'user' : 'dost', content),
        startCallback: async () => {
          if (alive) setState('live')
        },
        endCallback: async () => {
          if (alive) setState('ended')
        },
      })
      stop = () => void agent.stop().catch(() => {})
      await agent.start()
      if (!alive) return stop()
      if (!(await agent.waitForConnect(15)) && alive) {
        stop()
        throw new Error('timeout')
      }
    }
    connect().catch((err: unknown) => {
      if (!alive) return
      const name = err instanceof Error ? err.name : ''
      setError(
        name === 'NotAllowedError'
          ? 'Saath needs your microphone for this call. Allow it in your browser, then call again.'
          : name === 'NotFoundError'
            ? 'No microphone was found. Connect one, then call again.'
            : err instanceof Error && err.message === 'timeout'
              ? 'Dost did not pick up. Please call again.'
              : describeError(err),
      )
      setState('ended')
    })
    return () => {
      alive = false
      stop()
    }
  }, [lang])

  useEffect(() => {
    if (state !== 'live') return
    const t = window.setInterval(() => setSeconds((s) => s + 1), 1000)
    return () => window.clearInterval(t)
  }, [state])

  useEffect(() => {
    const before = document.activeElement as HTMLElement | null
    button.current?.focus()
    return () => before?.focus?.()
  }, [])

  useEffect(() => {
    log.current?.scrollTo({ top: log.current.scrollHeight })
  }, [lines])

  const getLevel = () => voice.current()

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') onClose()
    else if (e.key === 'Tab') e.preventDefault() // the one button is the only stop
  }

  return (
    <div className="incoming" role="dialog" aria-modal="true" aria-labelledby={titleId} onKeyDown={onKey}>
      <div className="incoming-card dost-live">
        <DostFace getLevel={getLevel} mood={state === 'live' ? 'listening' : state === 'ended' ? 'resting' : 'idle'} />
        <h2 className="incoming-title" id={titleId}>
          Dost (AI)
        </h2>
        <p className="muted dost-live-state" role="status">
          {state === 'connecting' ? 'Calling…' : state === 'live' ? 'Just talk. Dost is listening.' : 'Call ended'}
          {state !== 'connecting' && seconds > 0 && (
            <span className="mono" aria-hidden="true">
              {' '}
              {clock(seconds)}
            </span>
          )}
        </p>
        {error && (
          <p className="dost-live-alert" role="alert">
            {error}
          </p>
        )}
        {crisis && (
          <p className="dost-live-alert" role="alert" lang={htmlLang(lang)}>
            {crisis}
          </p>
        )}
        <div className="dost-live-lines" ref={log} role="log" aria-label="What was said">
          {lines.map((l) => (
            <p key={l.id} className={l.role}>
              <strong>{l.role === 'user' ? 'You' : 'Dost'}</strong>
              <span>{l.text}</span>
              {l.translation && <span className="muted">{l.translation}</span>}
            </p>
          ))}
        </div>
        <button ref={button} type="button" className="incoming-btn decline dost-live-end" onClick={onClose}>
          <PhoneOffIcon width={26} height={26} />
          <span>{state === 'ended' ? 'Close' : 'End call'}</span>
        </button>
      </div>
    </div>
  )
}
