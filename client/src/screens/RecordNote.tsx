import { useEffect, useMemo, useRef, useState } from 'react'
import { MicError, Recorder, type Recording } from '../audio/recorder'
import { audioUrl, describeError, type User } from '../lib/api'
import { familyApi, type NoteTarget, type VoiceNote } from '../lib/familyApi'
import { htmlLang, nativeName } from '../lib/languages'
import { HoldToTalk } from '../components/HoldToTalk'
import { Notice } from '../components/Notice'
import { TypeNote } from '../components/TypeNote'
import { CheckIcon, PlayIcon, RedoIcon, StopIcon } from '../components/Icons'
import '../family.css'
import { track } from '../lib/analytics'
import { BackButton } from '../components/BackButton'

type Phase = 'record' | 'review' | 'sending' | 'sent'

/**
 * Record a voice note of up to 30 s. The server turns it into the other person's
 * language, in your cloned voice when you have one, and keeps it for them.
 */
export function RecordNote({
  user,
  to,
  onBack,
  onDone,
}: {
  user: User
  to: NoteTarget
  onBack: () => void
  onDone: () => void
}) {
  const recorder = useMemo(() => new Recorder(), [])
  const [phase, setPhase] = useState<Phase>('record')
  const [take, setTake] = useState<Recording | null>(null)
  const [sent, setSent] = useState<VoiceNote | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [playing, setPlaying] = useState(false)
  const [typing, setTyping] = useState(false)
  const audio = useRef<HTMLAudioElement | null>(null)
  const previewUrl = useRef<string | null>(null)

  useEffect(
    () => () => {
      recorder.close()
      audio.current?.pause()
      if (previewUrl.current) URL.revokeObjectURL(previewUrl.current)
    },
    [recorder],
  )

  const stopAudio = () => {
    audio.current?.pause()
    audio.current = null
    setPlaying(false)
  }

  const playSrc = (src: string | null) => {
    if (playing) {
      stopAudio()
      return
    }
    if (!src) return
    const a = new Audio(src)
    audio.current = a
    a.onended = () => setPlaying(false)
    a.onerror = () => setPlaying(false)
    setPlaying(true)
    try {
      void a.play()?.catch(() => setPlaying(false))
    } catch {
      setPlaying(false)
    }
  }

  const playPreview = () => {
    if (!take) return
    if (previewUrl.current) URL.revokeObjectURL(previewUrl.current)
    previewUrl.current = URL.createObjectURL(take.blob)
    playSrc(previewUrl.current)
  }

  const send = async () => {
    if (!take) return
    stopAudio()
    setPhase('sending')
    setError(null)
    try {
      const note = await familyApi.sendNote(user.id, to.user.id, take.blob, to.replyToId ?? null)
      setSent(note)
      setPhase('sent')
      track('note_sent')
    } catch (err) {
      setError(describeError(err))
      setPhase('review')
    }
  }

  const theirLang = nativeName(to.user.language)

  return (
    <div className="record-note">
      <header className="page-head">
        <div className="page-head-title-row"><h1 className="display">
          {to.replyToId ? 'Reply to ' : 'A note for '}
          <em>{to.displayName}</em>
        </h1><BackButton label="Back" onClick={onBack} /></div>
        {!typing && (
          <p className="muted">
            Speak in your language. {to.displayName} hears it in{' '}
            <span lang={htmlLang(to.user.language)}>{theirLang}</span>
            {user.voice_id ? ', in your voice.' : '.'} Up to 30 seconds.
          </p>
        )}
      </header>

      {error && <Notice onClose={() => setError(null)}>{error}</Notice>}

      <section className="card record-card" aria-live="polite">
        {phase === 'record' && typing && (
          <TypeNote
            user={user}
            to={to}
            onError={setError}
            onSent={(note) => {
              setSent(note)
              setPhase('sent')
              track('note_sent')
            }}
          />
        )}

        {phase === 'record' && !typing && (
          <div className="record-stage">
            <HoldToTalk
              recorder={recorder}
              label={`Tap or hold to record a note for ${to.displayName}`}
              onRecorded={(rec) => {
                setTake(rec)
                setPhase('review')
              }}
              onTooShort={() => setError('That was too short. Tap to record, tap again to stop. Or hold the button while you speak.')}
              onError={(err) => setError(err instanceof MicError ? err.message : describeError(err))}
            />
            <p className="faint">Tap to record, tap again to stop. Or hold the button while you speak.</p>
          </div>
        )}

        {phase === 'record' && (
          <button type="button" className="btn-link note-mode" onClick={() => setTyping((t) => !t)}>
            {typing ? 'Speak it instead' : 'Type it instead'}
          </button>
        )}

        {(phase === 'review' || phase === 'sending') && take && (
          <div className="record-review">
            <p>
              <strong>{take.seconds.toFixed(1)} s</strong> <span className="muted">recorded</span>
            </p>
            <div className="btn-row">
              <button type="button" className="btn btn-ghost" onClick={playPreview} disabled={phase === 'sending'}>
                {playing ? <StopIcon /> : <PlayIcon />} {playing ? 'Stop' : 'Listen'}
              </button>
              <button
                type="button"
                className="btn btn-ghost"
                disabled={phase === 'sending'}
                onClick={() => {
                  stopAudio()
                  setTake(null)
                  setPhase('record')
                }}
              >
                <RedoIcon /> Record again
              </button>
              <button type="button" className="btn btn-primary" onClick={send} disabled={phase === 'sending'}>
                {phase === 'sending' ? `Translating to ${theirLang}…` : `Send to ${to.displayName}`}
              </button>
            </div>
          </div>
        )}

        {phase === 'sent' && sent && (
          <div className="record-sent">
            <p className="record-sent-title">
              <CheckIcon width={20} height={20} /> Sent to {to.displayName}
            </p>
            <p className="note-translation" lang={htmlLang(sent.targetLanguage)}>
              {sent.translation}
            </p>
            {sent.transcript !== sent.translation && (
              <p className="note-original faint">
                <span className="note-original-label">{typing ? 'You wrote' : 'You said'}</span>{' '}
                <span lang={htmlLang(sent.sourceLanguage)}>{sent.transcript}</span>
              </p>
            )}
            <div className="btn-row">
              {sent.audioUrl && (
                <button type="button" className="btn btn-ghost" onClick={() => playSrc(audioUrl(sent.audioUrl))}>
                  {playing ? <StopIcon /> : <PlayIcon />} {playing ? 'Stop' : `Hear what ${to.displayName} hears`}
                </button>
              )}
              <button type="button" className="btn btn-primary" onClick={onDone}>
                Done
              </button>
            </div>
          </div>
        )}
      </section>
    </div>
  )
}
