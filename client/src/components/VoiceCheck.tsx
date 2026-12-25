import { useId, useRef, useState, type ChangeEvent } from 'react'
import { ApiError, api, describeError, friendlyMessage, type VoiceVerdict } from '../lib/api'
import { Notice } from './Notice'

const VERDICT_TEXT: Record<VoiceVerdict, string> = {
  watermarked: 'This clip was made with Sarvam voice cloning.',
  not_detected: 'No Sarvam watermark was found. This does not prove that a real person is speaking.',
  inconclusive: 'There was not enough to tell. Try a clip longer than 5 seconds.',
}

/** The app's usual text for these two codes is about holding the talk button, so the server's is shown. */
function clipError(err: unknown): string {
  if (err instanceof ApiError && (err.code === 'no_audio' || err.code === 'audio_too_long')) {
    return friendlyMessage('unknown', err.serverMessage)
  }
  return describeError(err)
}

export function VoiceCheck() {
  const id = useId()
  const fileRef = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const [verdict, setVerdict] = useState<VoiceVerdict | null>(null)
  const [error, setError] = useState<string | null>(null)

  const onFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = '' // picking the same file again must fire another change
    if (!file) return
    setBusy(true)
    setVerdict(null)
    setError(null)
    try {
      setVerdict((await api.checkVoice(file)).verdict)
    } catch (err) {
      setError(clipError(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="card voice-check" aria-labelledby={`${id}-title`}>
      <h2 className="h2" id={`${id}-title`}>
        Check a clip
      </h2>
      <p className="muted" id={`${id}-about`}>
        Find out if a recording was made with Sarvam voice cloning. The clip is sent to Sarvam for checking, and Saath
        does not keep it.
      </p>
      <div className="field">
        <label htmlFor={`${id}-file`}>WAV file, up to 2 minutes and 10 MB</label>
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          onClick={() => fileRef.current?.click()}
          disabled={busy}
          aria-describedby={`${id}-about`}
        >
          {busy ? 'Checking…' : 'Choose a clip'}
        </button>
        <input
          ref={fileRef}
          id={`${id}-file`}
          className="sr-only"
          type="file"
          accept=".wav,audio/wav,audio/x-wav"
          onChange={onFile}
          disabled={busy}
          tabIndex={-1}
        />
      </div>
      {error && <Notice onClose={() => setError(null)}>{error}</Notice>}
      <div aria-live="polite">
        {busy && <span className="sr-only">Checking the clip</span>}
        {verdict && <p>{VERDICT_TEXT[verdict]}</p>}
      </div>
    </section>
  )
}
