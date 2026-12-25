import { useEffect, useRef, useState } from 'react'
import { loadGoogleIdentity } from '../lib/auth'
import '../auth.css'

/**
 * Google's own "Continue with Google" button (rendered by Google Identity Services).
 * Calls onCredential with the ID token; the parent posts it to our backend.
 */
export function GoogleSignIn({
  clientId,
  busy,
  onCredential,
}: {
  clientId: string
  busy: boolean
  onCredential: (credential: string) => void
}) {
  const slot = useRef<HTMLDivElement>(null)
  const latest = useRef(onCredential)
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading')

  useEffect(() => {
    latest.current = onCredential
  }, [onCredential])

  useEffect(() => {
    let alive = true
    setState('loading')
    loadGoogleIdentity().then(
      (gis) => {
        const el = slot.current
        if (!alive || !el) return
        gis.initialize({
          client_id: clientId,
          callback: (res) => {
            if (res?.credential) latest.current(res.credential)
          },
          cancel_on_tap_outside: true,
        })
        el.replaceChildren()
        gis.renderButton(el, {
          type: 'standard',
          theme: 'filled_black',
          shape: 'pill',
          size: 'large',
          text: 'continue_with',
          logo_alignment: 'left',
          width: Math.max(200, Math.min(400, Math.round(el.clientWidth || 320))),
        })
        setState('ready')
      },
      () => alive && setState('failed'),
    )
    return () => {
      alive = false
    }
  }, [clientId])

  return (
    <div className="gsi" data-state={state} aria-busy={busy || state === 'loading'}>
      <div ref={slot} className={`gsi-slot${busy ? ' is-busy' : ''}`} />
      {state === 'loading' && <p className="gsi-note">Loading Google sign-in…</p>}
      {state === 'failed' && (
        <p className="gsi-note" role="status">
          Google sign-in couldn't load. You can still continue below.
        </p>
      )}
      {busy && (
        <p className="gsi-note" role="status">
          Signing you in…
        </p>
      )}
    </div>
  )
}
