import { useEffect, useId, useRef, useState } from 'react'
import { api, describeError, type User } from '../lib/api'
import { dostLiveApi } from '../lib/dostLiveApi'
import { familyApi } from '../lib/familyApi'
import { followVoice } from '../lib/dostVoice'
import { htmlLang, langInfo } from '../lib/languages'
import { authInit } from '../lib/session'
import { useAwake } from '../hooks/useAwake'
import { DostFace } from './Dost'
import { PhoneIcon, PhoneOffIcon } from './Icons'

interface Line {
  id: number
  role: 'user' | 'dost'
  text: string
  translation?: string | null
}

const UNKNOWN = 'not known' // the agent's prompt skips a detail that says this

const clock = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`

/** Shown beside the call on a laptop, for someone who does not know how to start. */
const IDEAS = [
  "I want to call home, but I don't know what to say.",
  'Tell me a short story from a village.',
  'How do I say "I miss you" in Tamil?',
]

/** What Dost may know before it says hello. A slow or failed answer never holds the call up. */
async function aboutCaller(id: User['id'], name: string): Promise<Record<string, string>> {
  let timeout = 0
  const late = new Promise<[]>((done) => { timeout = window.setTimeout(() => done([]), 800) })
  const [family, starters, card] = await Promise.all([
    Promise.race([familyApi.family(id).catch(() => []), late]),
    Promise.race([api.nextCall(id).catch(() => []), late]),
    Promise.race([dostLiveApi.card().catch(() => ''), late]),
  ])
  window.clearTimeout(timeout)
  return {
    person_name: name === 'Guest' ? UNKNOWN : name.split(' ')[0],
    family_names: family.slice(0, 6).map((m) => m.nickname || m.user.name).join(', ') || UNKNOWN,
    last_topic: starters[0] || UNKNOWN,
    shared_card: name !== 'Guest' && typeof card === 'string' && card ? card : UNKNOWN,
  }
}

/** A hands-free call with Dost: you talk, Dost answers, and both are written down as you go. */
export function DostLive({ user, onClose, onAgain }: { user: User; onClose: () => void; onAgain: () => void }) {
  const { id: userId, name: userName, language: lang } = user
  const titleId = useId()
  const [state, setState] = useState<'connecting' | 'live' | 'ended'>('connecting')
  const [error, setError] = useState<string | null>(null)
  const [crisis, setCrisis] = useState<string | null>(null)
  const [lines, setLines] = useState<Line[]>([])
  const [seconds, setSeconds] = useState(0)
  const [agentState, setAgentState] = useState('')
  const [speechPending, setSpeechPending] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  const log = useRef<HTMLDivElement>(null)
  const voice = useRef<() => number>(() => 0)
  const audioRef = useRef<{ output: (chunk: Uint8Array, rate?: number) => Promise<void>; interrupt: () => void } | null>(null)
  const hushed = useRef(false)
  const stoppedReply = useRef(false)
  const nextReplyAfterStop = useRef(false)
  const said = useRef<Line[]>([])

  useAwake(true)

  useEffect(() => {
    let alive = true
    let nextId = 0
    let stop: () => Promise<void> = async () => {}
    let ending = false
    let firstAudio = true
    let firstTranscript = true
    let hasDostTranscript = false
    nextReplyAfterStop.current = false
    hushed.current = false
    stoppedReply.current = false
    audioRef.current = null
    setAgentState('')
    setSpeechPending(false)
    said.current = []
    const keep = () => {
      const all = said.current
      said.current = []
      if (all.some((l) => l.role === 'user')) dostLiveApi.keepNotes(all).catch(() => {}) // the call was fine without them
    }
    const finish = () => {
      if (ending) return
      ending = true
      setState('ended')
      void stop()
      keep()
    }
    const offline = () => finish()
    window.addEventListener('offline', offline)
    const heard = (role: Line['role'], text: string) => {
      const line = text.trim()
      if (!alive || !line) return
      if (role === 'user') {
        hushed.current = false
        stoppedReply.current = false
        hasDostTranscript = false
      }
      if (role === 'dost') {
        hasDostTranscript = true
        setSpeechPending(false)
      }
      if (firstTranscript) {
        firstTranscript = false
        console.debug('Dost transcript', performance.now())
      }
      const id = nextId++
      const item = { id, role, text: line }
      said.current = [...said.current, item] // now, since the call can end before the next render
      setLines((all) => [...all, item])
      const check = () => dostLiveApi.check(role, line)
      check().catch(() => new Promise((r) => window.setTimeout(r, 1500)).then(check)).then(
        (r) => {
          if (r.crisis) setCrisis(r.crisis)
          if (alive && r.translation) setLines((all) => all.map((l) => (l.id === id && l.text === line ? { ...l, translation: r.translation } : l)))
        },
        () => {}, // the caption is already on screen, and Dost has its own safety rules
      )
    }
    const connect = async () => {
      const [sdk, about] = await Promise.all([
        import('@sarvam/voice-agents-sdk/browser'),
        aboutCaller(userId, userName),
        navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } }).then((mic) => mic.getTracks().forEach((t) => t.stop())),
      ])
      if (!alive || ending) return
      let connected = () => {}
      const up = new Promise<'up'>((done) => (connected = () => done('up')))
      const audio = new sdk.BrowserAudioInterface()
      voice.current = followVoice(audio)
      const play = audio.output.bind(audio)
      audio.output = async (chunk, rate) => {
        if (firstAudio) {
          firstAudio = false
          console.debug('Dost first audio', performance.now())
        }
        if (!hushed.current) await play(chunk, rate)
      }
      audioRef.current = audio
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
          if (s === sdk.AgentState.SPEAKING && stoppedReply.current) {
            if (!nextReplyAfterStop.current) return
            stoppedReply.current = false
            hushed.current = false
            nextReplyAfterStop.current = false
          }
          setAgentState(s)
          if (s === sdk.AgentState.SPEAKING) setSpeechPending(!hasDostTranscript)
          if (s === sdk.AgentState.LISTENING) {
            setSpeechPending(false)
            // The SDK says this only once a reply is over, so the next one is new.
            hasDostTranscript = false
            nextReplyAfterStop.current = stoppedReply.current
          }
          if (s === sdk.AgentState.CONNECTED) connected()
        },
        endCallback: async () => {
          finish()
        },
      })
      let stopping: Promise<void> | null = null
      stop = () => (stopping ??= agent.stop().catch(() => {}))
      await agent.start()
      if (!alive || ending) return void (await stop())
      const down = agent.waitForDisconnect().then(() => 'down' as const)
      const late = new Promise<'late'>((done) => window.setTimeout(() => done('late'), 15_000))
      if ((await Promise.race([up, down, late])) !== 'up') {
        stop()
        throw new Error('timeout')
      }
      if (alive && !ending) setState('live')
      // Any ending, a dropped network included: say so and let the microphone go.
      void down.then(finish)
    }
    connect().catch((err: unknown) => {
      if (!alive) return
      void stop()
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
      window.removeEventListener('offline', offline)
      void stop()
      audioRef.current = null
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
  }, [lines, speechPending, state])

  const getLevel = () => voice.current()

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') onClose()
    else if (e.key === 'Tab') {
      const buttons = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('button:not([disabled])'))
      const first = buttons[0]
      const last = buttons.at(-1)
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault()
        last?.focus()
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault()
        first?.focus()
      }
    }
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
        <div className="video-stage dost-live-stage" data-count={1}>
          <figure className="video-tile dost">
            <DostFace getLevel={getLevel} mood={state === 'live' ? 'listening' : state === 'ended' ? 'resting' : 'idle'} />
          </figure>
        </div>
        <p
          className="muted dost-live-state"
          data-mode={state === 'connecting' ? 'calling' : state === 'ended' ? 'ended' : agentState === 'speaking' && !stoppedReply.current ? 'speaking' : 'listening'}
          role="status"
        >
          {state === 'connecting'
            ? 'Calling…'
            : state === 'ended'
              ? 'Call ended'
              : agentState === 'speaking' && !stoppedReply.current
                ? 'Dost is talking...'
                : agentState === 'listening' || stoppedReply.current
                  ? 'Your turn. Just talk.'
                  : 'Just talk. Dost is listening.'}
        </p>
        {error && (
          <p className="dost-live-alert dost-live-message" role="alert">
            {error}
          </p>
        )}
        {crisis && (
          <p className="dost-live-alert dost-live-message" role="alert" lang={htmlLang(lang)}>
            {crisis}
          </p>
        )}
        {(lines.length > 0 || (state === 'live' && speechPending)) && <div className="feed dost-live-feed" ref={log} role="log" aria-label="What was said">
          {lines.map((l) => (
            <p key={l.id} className={`bubble ${l.role === 'user' ? 'mine user' : 'dost'}`}>
              <strong className="who">{l.role === 'user' ? 'You' : 'Dost'}</strong>
              <span className="said">{l.text}</span>
              {l.translation && <span className="muted">{l.translation}</span>}
            </p>
          ))}
          {state === 'live' && speechPending && (
            <p className="bubble dost"><strong className="who">Dost</strong><span className="said">Waiting for Dost’s words…</span></p>
          )}
        </div>}
        <aside className="dost-live-ideas" aria-label="Things you can say">
          <h3>You can say</h3>
          <ul>
            {IDEAS.map((idea) => (
              <li key={idea}>{idea}</li>
            ))}
          </ul>
        </aside>
        <div className="call-actions dost-live-actions" data-state={state}>
          {state === 'live' && agentState === 'speaking' && (
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => {
                stoppedReply.current = true
                nextReplyAfterStop.current = false
                hushed.current = true
                audioRef.current?.interrupt()
                setAgentState('listening')
                setSpeechPending(false)
                button.current?.focus()
              }}
            >
              Stop talking
            </button>
          )}
          {state === 'ended' && (
            <button type="button" className="btn btn-primary" onClick={onAgain}>
              <PhoneIcon /> Call again
            </button>
          )}
          <button ref={button} type="button" className="btn btn-danger" onClick={onClose}>
            <PhoneOffIcon /> {state === 'ended' ? 'Close' : 'End call'}
          </button>
        </div>
      </div>
    </div>
  )
}
