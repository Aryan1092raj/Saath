import { useEffect, useId, useRef, useState } from 'react'
import { api, describeError, type User } from '../lib/api'
import { dostLiveApi } from '../lib/dostLiveApi'
import { familyApi } from '../lib/familyApi'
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

const UNKNOWN = 'not known' // the agent's prompt skips a detail that says this

const clock = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`

/** What Dost may know before it says hello. A slow or failed answer never holds the call up. */
async function aboutCaller(id: User['id'], name: string): Promise<Record<string, string>> {
  const late = new Promise<[]>((done) => window.setTimeout(() => done([]), 3000))
  const [family, starters, card] = await Promise.all([
    Promise.race([familyApi.family(id).catch(() => []), late]),
    Promise.race([api.nextCall(id).catch(() => []), late]),
    Promise.race([dostLiveApi.card().catch(() => ''), late]),
  ])
  return {
    person_name: name === 'Guest' ? UNKNOWN : name.split(' ')[0],
    family_names: family.slice(0, 6).map((m) => m.nickname || m.user.name).join(', ') || UNKNOWN,
    last_topic: starters[0] || UNKNOWN,
    shared_card: name !== 'Guest' && typeof card === 'string' && card ? card : UNKNOWN,
  }
}

/** A hands-free call with Dost: you talk, Dost answers, and both are written down as you go. */
export function DostLive({ user, onClose }: { user: User; onClose: () => void }) {
  const { id: userId, name: userName, language: lang } = user
  const titleId = useId()
  const [state, setState] = useState<'connecting' | 'live' | 'ended'>('connecting')
  const [error, setError] = useState<string | null>(null)
  const [crisis, setCrisis] = useState<string | null>(null)
  const [lines, setLines] = useState<Line[]>([])
  const [seconds, setSeconds] = useState(0)
  const button = useRef<HTMLButtonElement>(null)
  const log = useRef<HTMLDivElement>(null)
  const voice = useRef<() => number>(() => 0)
  const said = useRef<Line[]>([])

  useEffect(() => {
    let alive = true
    let nextId = 0
    let stop = () => {}
    said.current = []
    const keep = () => {
      const all = said.current
      said.current = []
      if (all.some((l) => l.role === 'user')) dostLiveApi.keepNotes(all).catch(() => {}) // the call was fine without them
    }
    const heard = (role: Line['role'], text: string) => {
      const line = text.trim()
      if (!alive || !line) return
      const id = nextId++
      const add = (all: Line[]): Line[] => {
        // Someone who goes on after a short pause is sent again from the start, so the longer line wins.
        const last = all.at(-1)
        const again = last?.role === role && line.startsWith(last.text.replace(/[\s.,!?।]+$/, ''))
        return [...(again ? all.slice(0, -1) : all), { id, role, text: line }]
      }
      said.current = add(said.current) // now, since the call can end before the next render
      setLines(add)
      const check = () => dostLiveApi.check(role, line)
      check().catch(() => new Promise((r) => window.setTimeout(r, 1500)).then(check)).then(
        (r) => {
          if (!alive) return
          if (r.crisis) setCrisis(r.crisis)
          if (r.translation) setLines((all) => all.map((l) => (l.id === id ? { ...l, translation: r.translation } : l)))
        },
        () => {}, // the caption is already on screen, and Dost has its own safety rules
      )
    }
    const connect = async () => {
      const [sdk, about] = await Promise.all([
        import('@sarvam/voice-agents-sdk/browser'),
        aboutCaller(userId, userName),
        // Asked for here, because the SDK hides a blocked microphone.
        navigator.mediaDevices.getUserMedia({ audio: true }).then((mic) => mic.getTracks().forEach((t) => t.stop())),
      ])
      if (!alive) return
      let connected = () => {}
      const up = new Promise<'up'>((done) => (connected = () => done('up')))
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
          agent_variables: about,
        },
        audioInterface: audio,
        transcriptCallback: async ({ role, content }) => heard(role === 'user' ? 'user' : 'dost', content),
        // startCallback comes before there is a connection, so it can't say the call is live.
        stateCallback: (s) => {
          if (s === sdk.AgentState.CONNECTED) connected()
        },
        endCallback: async () => {
          if (alive) setState('ended')
        },
      })
      stop = () => void agent.stop().catch(() => {})
      await agent.start()
      if (!alive) return stop()
      const down = agent.waitForDisconnect().then(() => 'down' as const)
      const late = new Promise<'late'>((done) => window.setTimeout(() => done('late'), 15_000))
      if ((await Promise.race([up, down, late])) !== 'up') {
        stop()
        throw new Error('timeout')
      }
      if (alive) setState('live')
      // Any ending, a dropped network included: say so and let the microphone go.
      void down.then(() => {
        if (alive) setState('ended')
        stop()
        keep()
      })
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
              : name === 'RateLimitError'
                ? 'Dost has had a lot of calls. Please try again later.'
                : describeError(err),
      )
      setState('ended')
    })
    return () => {
      alive = false
      stop()
      keep()
    }
  }, [lang, userId, userName])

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
    <div className="dost-room" role="dialog" aria-modal="true" aria-labelledby={titleId} onKeyDown={onKey}>
      <div className="call">
        <header className="call-head">
          <h2 id={titleId}>Dost (AI)</h2>
          {seconds > 0 && (
            <span className="mono" aria-hidden="true">
              {clock(seconds)}
            </span>
          )}
        </header>
        <div className="video-stage" data-count={1}>
          <figure className="video-tile dost">
            <DostFace getLevel={getLevel} mood={state === 'live' ? 'listening' : state === 'ended' ? 'resting' : 'idle'} />
          </figure>
        </div>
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
        <div className="feed" ref={log} role="log" aria-label="What was said">
          {lines.map((l) => (
            <p key={l.id} className={`bubble ${l.role === 'user' ? 'mine user' : 'dost'}`}>
              <strong className="who">{l.role === 'user' ? 'You' : 'Dost'}</strong>
              <span className="said">{l.text}</span>
              {l.translation && <span className="muted">{l.translation}</span>}
            </p>
          ))}
        </div>
        <p className="muted dost-live-state" role="status">
          {state === 'connecting' ? 'Calling…' : state === 'live' ? 'Just talk. Dost is listening.' : 'Call ended'}
        </p>
        <div className="call-actions">
          <button ref={button} type="button" className="btn btn-danger" onClick={onClose}>
            <PhoneOffIcon /> {state === 'ended' ? 'Close' : 'End call'}
          </button>
        </div>
      </div>
    </div>
  )
}
