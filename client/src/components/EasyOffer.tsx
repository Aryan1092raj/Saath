import { useState } from 'react'
import { describeError, type User } from '../lib/api'
import { elderApi } from '../lib/elderApi'
import { easyT } from '../lib/easyI18n'
import { htmlLang } from '../lib/languages'

/**
 * Onboarding's one-tap offer: "Is this for a grandparent? Use easy mode".
 * Shown once, above the voice step; it can be turned off later in Settings.
 */
export function EasyOffer({ user, easy, onEasyChange }: { user: User; easy: boolean; onEasyChange: (on: boolean) => void }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const turnOn = async () => {
    setBusy(true)
    setError(null)
    try {
      onEasyChange(await elderApi.setEasyMode(user.id, true))
    } catch (err) {
      setError(describeError(err))
    } finally {
      setBusy(false)
    }
  }

  if (easy) {
    return (
      <div className="easy-offer on" role="status">
        <p>
          <strong lang={htmlLang(user.language)}>{easyT(user.language, 'easyName')}</strong> is on. Big text, big buttons. You
          can turn it off in Settings.
        </p>
      </div>
    )
  }
  return (
    <div className="easy-offer">
      <p>
        <strong>Is this for a grandparent?</strong> Easy mode shows very big text, four family buttons and one big Answer
        when someone calls.
      </p>
      <button type="button" className="btn btn-primary" onClick={turnOn} disabled={busy}>
        {busy ? 'Turning on…' : 'Use easy mode'}
      </button>
      {error && (
        <p className="faint" role="alert">
          {error}
        </p>
      )}
    </div>
  )
}
