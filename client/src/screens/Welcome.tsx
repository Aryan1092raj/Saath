import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { api, describeError, type User } from '../lib/api'
import type { LangCode } from '../lib/languages'
import { LanguageGrid } from '../components/LanguageGrid'
import { LanguageBridge, type BridgeSide } from '../components/LanguageBridge'
import { Notice } from '../components/Notice'
import { ArrowIcon, BackIcon, DownIcon, PhoneIcon } from '../components/Icons'
import { prefersReducedMotion } from '../three/support'
import { WelcomeLanding } from './WelcomeLanding'
import { GoogleSignIn } from '../components/GoogleSignIn'
import { useTilt } from '../hooks/useTilt'
import { SplitText } from '../components/SplitText'
import { fetchAuthConfig, signInWithGoogle, toUser, updateUser, type GoogleUser } from '../lib/auth'

/** The two lines the hero's bridge can send across, one per direction. */
export const SAMPLES: Record<
  BridgeSide,
  { said: string; text: string; textLang: string; heard: string; translated: string; translatedLang: string; route: string }
> = {
  you: {
    said: 'You said',
    text: 'Did you eat, Nani?',
    textLang: 'en',
    heard: 'Nani hears',
    translated: 'சாப்பிட்டீங்களா பாட்டி?',
    translatedLang: 'ta',
    route: 'en-IN → ta-IN',
  },
  them: {
    said: 'Nani said',
    text: 'சாப்பிட்டேன். நீ சாப்பிட்டியா?',
    textLang: 'ta',
    heard: 'You hear',
    translated: 'I ate. Did you eat?',
    translatedLang: 'en',
    route: 'ta-IN → en-IN',
  },
}

/** The maker's real voice, then the same line in Tamil from its clone. */
const VOICE_LINE = ['/hear/you-en.mp3', '/hear/you-ta.mp3']

export function Welcome({
  invited,
  onDemo,
  onPair,
  onDone,
}: {
  invited: string | null
  /** Opens a translated call with Dost, with no sign-up. */
  onDemo: () => Promise<void>
  onPair: () => Promise<void>
  onDone: (user: User) => void
}) {
  const [step, setStep] = useState<0 | 1>(0)
  const [name, setName] = useState('')
  const [language, setLanguage] = useState<LangCode | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // Google sign-in: shown only when the server has a client id.
  const [googleClientId, setGoogleClientId] = useState<string | null>(null)
  const [googleUser, setGoogleUser] = useState<GoogleUser | null>(null)
  const [googleBusy, setGoogleBusy] = useState(false)
  const tilt = useTilt<HTMLElement>(4)
  // Which way the hero's sample line goes, and how many times an orb was tapped (restarts the bubbles).
  const [side, setSide] = useState<BridgeSide>('you')
  const [plays, setPlays] = useState(0)
  const nameRef = useRef<HTMLInputElement>(null)
  const sample = SAMPLES[side]

  const voice = useRef<HTMLAudioElement | null>(null)
  const playSample = useCallback((s: BridgeSide) => {
    setSide(s)
    setPlays((n) => n + 1)
    voice.current?.pause()
    if (s !== 'you') return
    const audio = (voice.current ??= new Audio()) // one element, so phones let the second clip play too
    let i = 0
    const next = () => {
      if (i >= VOICE_LINE.length) return
      audio.src = VOICE_LINE[i++]
      void audio.play()?.catch(() => undefined)
    }
    audio.onended = next
    next()
  }, [])
  useEffect(() => () => voice.current?.pause(), [])

  /** The landing's buttons bring you back up to the name field. */
  const toForm = useCallback(() => {
    const input = nameRef.current
    if (!input) return
    input.scrollIntoView?.({ behavior: prefersReducedMotion() ? 'auto' : 'smooth', block: 'center' })
    input.focus({ preventScroll: true })
  }, [])

  const toHow = useCallback(() => {
    document.getElementById('how')?.scrollIntoView?.({ behavior: prefersReducedMotion() ? 'auto' : 'smooth', block: 'start' })
  }, [])

  useEffect(() => {
    let alive = true
    fetchAuthConfig().then((id) => alive && setGoogleClientId(id))
    return () => {
      alive = false
    }
  }, [])

  const onGoogleCredential = useCallback(
    async (credential: string) => {
      setGoogleBusy(true)
      setError(null)
      try {
        const u = await signInWithGoogle(credential)
        if (u.needs_language) {
          // New account: ask which language they speak, then save it.
          setGoogleUser(u)
          setName(u.name)
          setLanguage(null)
          setStep(1)
        } else onDone(toUser(u))
      } catch (err) {
        setError(describeError(err))
      } finally {
        setGoogleBusy(false)
      }
    },
    [onDone],
  )

  const nextFromName = (e: FormEvent) => {
    e.preventDefault()
    if (name.trim()) setStep(1)
  }

  const demo = async (open: () => Promise<void>) => {
    setBusy(true)
    setError(null)
    try {
      await open()
    } catch (err) {
      setError(describeError(err))
      setBusy(false)
    }
  }

  const create = async () => {
    if (!language || !name.trim()) return
    setBusy(true)
    setError(null)
    try {
      if (googleUser) {
        onDone(toUser(await updateUser(googleUser.id, { language })))
        return
      }
      const user = await api.createUser(name.trim(), language)
      onDone({ ...user, voice_id: user.voice_id ?? null })
    } catch (err) {
      setError(describeError(err))
    } finally {
      setBusy(false)
    }
  }

  return step === 0 ? (
    <div className="welcome-page">
      <section className="welcome" aria-label="Welcome">
        <div className="welcome-main">
          {invited && (
            <Notice kind="info">
              Your family invited you to a call (<strong className="mono">{invited}</strong>). Tell us who you are and
              you'll go straight in.
            </Notice>
          )}
          <p className="eyebrow rise">
            <span lang="hi">साथ</span> · together
          </p>
          <h1 className="display welcome-title">
            <SplitText
              id="welcome-title"
              parts={['Talk to family in ', { em: 'their', className: 'them' }, ' language, in ', { em: 'your' }, ' voice.']}
            />
          </h1>
          <p className="lede rise" style={{ ['--d' as string]: '0.08s' }}>
            You speak English. Nani hears Tamil and it still sounds like you. She answers in Tamil and you hear it in
            English, in her voice.
          </p>

          <form className="card form-card rise" style={{ ['--d' as string]: '0.12s' }} onSubmit={nextFromName}>
            <p className="step-label mono" aria-hidden="true">
              Step <b>01</b> / 02
            </p>
            {error && <Notice onClose={() => setError(null)}>{error}</Notice>}
            {googleClientId && (
              <div className="auth-block">
                <GoogleSignIn clientId={googleClientId} busy={googleBusy} onCredential={onGoogleCredential} />
                <p className="auth-or">or continue without an account</p>
              </div>
            )}
            {!invited && (
              <div className="field">
                <button type="button" className="btn btn-primary btn-block" onClick={() => void demo(onDemo)} disabled={busy} aria-busy={busy || undefined}>
                  <PhoneIcon /> {busy ? 'Opening the demo…' : 'Try a demo call'}
                </button>
                <p className="faint">No sign-up. Dost, our AI, speaks Hindi and you hear it in English.</p>
              </div>
            )}
            {!invited && (
              <div className="field">
                <button type="button" className="btn btn-ghost btn-block" onClick={() => void demo(onPair)} disabled={busy}>
                  <PhoneIcon /> Be both people in a call
                </button>
              </div>
            )}
            <div className="field">
              <label htmlFor="name">What does your family call you?</label>
              <div className="input-row">
                <input
                  id="name"
                  ref={nameRef}
                  className="input"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Asha, Chotu, Nani…"
                  autoComplete="given-name"
                  maxLength={40}
                  enterKeyHint="next"
                />
                <button className={`btn ${invited ? 'btn-primary' : 'btn-ghost'}`} disabled={!name.trim()}>
                  Continue <ArrowIcon />
                </button>
              </div>
            </div>
          </form>
        </div>

        <aside
          className="hero-panel welcome-hero tilt rise"
          style={{ ['--d' as string]: '0.1s' }}
          aria-label="How a Saath call sounds"
          ref={tilt}
        >
          <div className="panel-bar mono" aria-hidden="true">
            <span>
              <span className="dot live" /> live call
            </span>
            <span>{sample.route}</span>
          </div>
          <div className="tilt-layer tilt-layer-back">
            <LanguageBridge
              left={
                <>
                  <small>{side === 'you' ? 'You speak' : 'You hear'}</small>English
                </>
              }
              right={
                <>
                  <small>{side === 'you' ? 'Nani hears' : 'Nani speaks'}</small>
                  <span lang="ta">தமிழ்</span>
                </>
              }
              actions={{
                you: 'Send your line to Nani: English to Tamil',
                them: 'Hear Nani’s reply: Tamil to English',
              }}
              onPlay={playSample}
            />
          </div>
          <div
            className={`hero-scene tilt-layer${plays > 0 ? ' played' : ''}`}
            data-side={side}
            key={plays}
            aria-hidden="true"
          >
            <div className={`bubble-mini${side === 'them' ? ' them-said' : ''}`} lang={sample.textLang}>
              <small>{sample.said}</small>
              {sample.text}
            </div>
            <div className={`bubble-mini right${side === 'them' ? ' you-hear' : ''}`} lang={sample.translatedLang}>
              <small>{sample.heard}</small>
              {sample.translated}
            </div>
          </div>
          <p className="panel-hint mono" aria-hidden="true">
            Tap the first orb. That's my real voice, then Saath's Tamil in the same voice. · drag to turn
          </p>
          <p className="sr-only" aria-live="polite">
            {plays > 0 ? `${sample.said}: ${sample.text}. ${sample.heard}: ${sample.translated}` : ''}
          </p>
        </aside>

        <button type="button" className="scroll-cue mono" onClick={toHow}>
          How it works <DownIcon width={16} height={16} />
        </button>
      </section>

      <WelcomeLanding onStart={toForm} sample={SAMPLES.you} />
    </div>
  ) : (
    <div className="lang-step rise">
      <div className="lang-step-head">
        <button
          type="button"
          className="btn-link back"
          onClick={() => {
            if (googleUser) {
              setGoogleUser(null)
              setName('')
            }
            setStep(0)
          }}
        >
          <BackIcon width={16} height={16} /> Back
        </button>
        <p className="step-label mono" aria-hidden="true">
          Step <b>02</b> / 02
        </p>
        <h1 className="h1">Which language do you speak, {name.trim()}?</h1>
        <p className="lede">Speak it freely. Mixing in English is fine too.</p>
        {googleUser?.email && (
          <p className="auth-who">
            {googleUser.picture && <img src={googleUser.picture} alt="" width={28} height={28} referrerPolicy="no-referrer" />}
            Signed in as {googleUser.email}
          </p>
        )}
      </div>
      <div className="lang-step-body">
        {error && <Notice onClose={() => setError(null)}>{error}</Notice>}
        <LanguageGrid value={language} onChange={setLanguage} label="Language you speak" />
        <button
          className="btn btn-primary btn-block"
          disabled={!language || busy}
          onClick={create}
        >
          {busy ? 'Setting up…' : 'This is my language'} {!busy && <ArrowIcon />}
        </button>
      </div>
    </div>
  )
}
