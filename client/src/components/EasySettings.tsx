import { useId, useState } from 'react'
import { describeError, type User } from '../lib/api'
import { elderApi } from '../lib/elderApi'

export type ReminderPermission = 'granted' | 'denied' | 'default' | 'unsupported'

export function reminderPermission(): ReminderPermission {
  if (typeof window === 'undefined' || typeof window.Notification !== 'function') return 'unsupported'
  const p = window.Notification.permission
  return p === 'granted' || p === 'denied' ? p : 'default'
}

/**
 * Settings: easy mode, call reminders (the browser asks for permission only when this
 * button is pressed, never on its own) and the way to planned calls.
 */
export function EasySettings({
  user,
  easy,
  onEasyChange,
  onOpenSchedules,
}: {
  user: User
  easy: boolean
  onEasyChange: (on: boolean) => void
  onOpenSchedules?: () => void
}) {
  const ids = useId()
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [permission, setPermission] = useState<ReminderPermission>(reminderPermission)

  const toggle = async (on: boolean) => {
    setSaving(true)
    setError(null)
    try {
      onEasyChange(await elderApi.setEasyMode(user.id, on))
    } catch (err) {
      setError(describeError(err))
    } finally {
      setSaving(false)
    }
  }

  const askPermission = async () => {
    if (typeof window.Notification !== 'function') return
    try {
      const p = await window.Notification.requestPermission()
      setPermission(p === 'granted' || p === 'denied' ? p : 'default')
    } catch {
      setPermission(reminderPermission())
    }
  }

  return (
    <section className="card settings-card" aria-labelledby={`${ids}-easy`}>
      <h2 className="card-title" id={`${ids}-easy`}>
        Easy mode and reminders
      </h2>
      <label className="settings-row settings-switch">
        <span>
          <span className="settings-label">Easy mode</span>
          <span className="muted small">
            For grandparents: very big text, four family buttons, one big Answer when someone calls, no animations.
            Words show in your own language.
          </span>
        </span>
        <input type="checkbox" checked={easy} disabled={saving} onChange={(e) => toggle(e.target.checked)} />
      </label>
      {error && (
        <p className="settings-error" role="alert">
          {error}
        </p>
      )}
      <div className="settings-row">
        <div>
          <p className="settings-label">Call reminders</p>
          <p className="muted small">
            {permission === 'granted'
              ? 'On. Saath also shows a reminder in the app when a planned call is due.'
              : permission === 'denied'
                ? 'Blocked in this browser. Saath still shows reminders inside the app. To allow them, change the site settings.'
                : permission === 'unsupported'
                  ? 'This browser can’t show reminders outside the app. Saath shows them inside the app.'
                  : 'Get a notification when a planned call is due, even in another tab.'}
          </p>
        </div>
        {permission === 'default' && (
          <button type="button" className="btn btn-ghost btn-sm" onClick={askPermission}>
            Allow reminders
          </button>
        )}
      </div>
      {onOpenSchedules && (
        <div className="btn-row">
          <button type="button" className="btn btn-ghost" onClick={onOpenSchedules}>
            Planned calls
          </button>
        </div>
      )}
    </section>
  )
}
