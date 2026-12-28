import { useEffect, useId, useState } from 'react'
import { describeError, type User } from '../lib/api'
import { accountApi, type SignedInDevice } from '../lib/accountApi'
import { LANGUAGES, isLangCode, type LangCode } from '../lib/languages'
import { loadRomanPref, saveRomanPref } from '../lib/shareApi'
import { loadLivePref, saveLivePref } from '../lib/storage'
import { COLOURS, type Colour, type Theme } from '../lib/theme'
import { Notice } from '../components/Notice'
import { MicIcon, MoonIcon, SunIcon } from '../components/Icons'
import { agoText, daysSinceIso } from '../lib/familyApi'
import { CoworkCard } from '../components/CoworkCard'
import { MemoryCard } from '../components/MemoryCard'
import { EasySettings } from '../components/EasySettings'
import { Bone, SkeletonGroup } from '../components/Skeleton'
import { analyticsOptedOut, browserSaysNoTracking, setAnalyticsOptOut } from '../lib/analytics'
import '../settings.css'
import { BackButton } from '../components/BackButton'

export const DELETE_WORD = 'DELETE'

/** What deleting an account removes and keeps; the FAQ says the same in more words. */
export const DELETE_REMOVES = [
  'Your name, email, Google link and cloned voice (also deleted at Sarvam)',
  'Voice notes, letters and wishes you sent, with their audio',
  'Photos you shared in calls, your recaps and memory-book recaps',
  'Nicknames and birthdays you saved, plus care notes about you',
  'Every sign-in on every device',
]
export const DELETE_KEEPS =
  'Calls you shared stay in the other person’s history with your name shown as “Deleted user”. Your words in those calls stay as text, without the audio in your voice.'

interface Props {
  user: User
  theme: Theme
  onThemeChange: (theme: Theme) => void
  onUserChange: (user: User) => void
  onRedoVoice: () => void
  /** Signed out (or deleted): the app clears its state and shows Welcome with this note. */
  onSignedOut: (note: string | null) => void
  onBack: () => void
  /** Easy mode for grandparents (kept on the server, per person). */
  easy?: boolean
  onEasyChange?: (on: boolean) => void
  /** Opens planned calls. */
  onOpenSchedules?: () => void
  /** Opens the privacy policy or the terms. */
  onOpenPage?: (page: 'privacy' | 'terms' | 'guide' | 'faq') => void
}

/** Settings and privacy: profile, voice, preferences, devices, your data, delete account. */
export function Settings({
  user,
  theme,
  onThemeChange,
  onUserChange,
  onRedoVoice,
  onSignedOut,
  onBack,
  easy = false,
  onEasyChange,
  onOpenSchedules,
  onOpenPage,
}: Props) {
  const ids = useId()
  const [counting, setCounting] = useState(() => !analyticsOptedOut())
  const noTrack = browserSaysNoTracking()
  const [name, setName] = useState(user.name)
  const [language, setLanguage] = useState<LangCode>(user.language)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [ok, setOk] = useState<string | null>(null)

  const [confirmVoice, setConfirmVoice] = useState(false)
  const [voiceBusy, setVoiceBusy] = useState(false)

  const [roman, setRoman] = useState(loadRomanPref)
  const [liveDefault, setLiveDefault] = useState(loadLivePref)

  const [devices, setDevices] = useState<SignedInDevice[] | null>(null)
  const [deviceBusy, setDeviceBusy] = useState<number | 'all' | 'this' | null>(null)

  const [exporting, setExporting] = useState(false)
  const [typed, setTyped] = useState('')
  const [deleting, setDeleting] = useState(false)

  useEffect(() => {
    let alive = true
    accountApi.devices().then(
      (d) => alive && setDevices(d),
      () => alive && setDevices([]),
    )
    return () => {
      alive = false
    }
  }, [])

  const cleanName = name.trim().replace(/\s+/g, ' ')
  const profileChanged = cleanName !== user.name || language !== user.language
  const nameOk = cleanName.length > 0 && cleanName.length <= 40

  const done = (message: string) => {
    setError(null)
    setOk(message)
  }
  const fail = (err: unknown) => {
    setOk(null)
    setError(describeError(err))
  }

  const saveProfile = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!nameOk || !profileChanged) return
    setSaving(true)
    try {
      const patch: { name?: string; language?: string } = {}
      if (cleanName !== user.name) patch.name = cleanName
      if (language !== user.language) patch.language = language
      const saved = await accountApi.updateProfile(user.id, patch)
      const next: User = {
        ...user,
        name: typeof saved.name === 'string' ? saved.name : cleanName,
        language: isLangCode(saved.language) ? saved.language : language,
      }
      onUserChange(next)
      setName(next.name)
      done('Saved. Family will hear you in your new settings from the next call.')
    } catch (err) {
      fail(err)
    } finally {
      setSaving(false)
    }
  }

  const deleteVoice = async () => {
    setVoiceBusy(true)
    try {
      const out = await accountApi.deleteVoice(user.id)
      onUserChange({ ...user, voice_id: null })
      setConfirmVoice(false)
      done(
        out.upstream === 'failed'
          ? 'Your voice is removed from Saath. Sarvam could not be reached to delete its copy; it will not be used again.'
          : 'Your cloned voice is deleted. Family will hear a standard voice until you record again.',
      )
    } catch (err) {
      fail(err)
    } finally {
      setVoiceBusy(false)
    }
  }

  const signOutDevice = async (d: SignedInDevice) => {
    setDeviceBusy(d.id)
    try {
      await accountApi.signOutDevice(d.id)
      setDevices((list) => list?.filter((x) => x.id !== d.id) ?? null)
    } catch (err) {
      fail(err)
    } finally {
      setDeviceBusy(null)
    }
  }

  const signOut = async (everywhere: boolean) => {
    setDeviceBusy(everywhere ? 'all' : 'this')
    try {
      if (everywhere) await accountApi.signOutEverywhere()
      else await accountApi.signOut()
    } catch {
      /* the local session is gone either way */
    }
    onSignedOut(everywhere ? 'You are signed out on every device.' : null)
  }

  const download = async () => {
    setExporting(true)
    try {
      const blob = await accountApi.exportData(user.id)
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `saath-data-${new Date().toISOString().slice(0, 10)}.json`
      document.body.appendChild(a)
      a.click()
      a.remove()
      setTimeout(() => URL.revokeObjectURL(url), 10_000)
      done('Your data is downloading as a JSON file.')
    } catch (err) {
      fail(err)
    } finally {
      setExporting(false)
    }
  }

  const deleteAccount = async (e: React.FormEvent) => {
    e.preventDefault()
    if (typed.trim().toUpperCase() !== DELETE_WORD) return
    setDeleting(true)
    try {
      await accountApi.deleteAccount(user.id, typed.trim())
      onSignedOut('Your account is deleted. Thank you for calling family with Saath.')
    } catch (err) {
      fail(err)
      setDeleting(false)
    }
  }

  return (
    <div className="settings-screen">
      <header className="page-head">
        <div className="page-head-title-row"><h1 className="display">
          You, your voice, <em>your data</em>
        </h1><BackButton label="Back" onClick={onBack} /></div>
        <p className="muted">Change how Saath knows you, choose your defaults and see or remove what is kept.</p>
      </header>

      {error && <Notice onClose={() => setError(null)}>{error}</Notice>}
      {ok && (
        <Notice kind="ok" onClose={() => setOk(null)}>
          {ok}
        </Notice>
      )}

      <div className="settings-cols">
        <div className="settings-col">
          <section className="card settings-card" aria-labelledby={`${ids}-profile`}>
            <h2 className="card-title" id={`${ids}-profile`}>
              Profile
            </h2>
            <form className="settings-form" onSubmit={saveProfile}>
              <div className="field">
                <label htmlFor={`${ids}-name`}>Your name</label>
                <input
                  id={`${ids}-name`}
                  className="input"
                  value={name}
                  maxLength={40}
                  autoComplete="name"
                  onChange={(e) => setName(e.target.value)}
                  aria-invalid={!nameOk}
                />
              </div>
              <div className="field">
                <label htmlFor={`${ids}-lang`}>The language you speak</label>
                <select
                  id={`${ids}-lang`}
                  className="input settings-select"
                  value={language}
                  onChange={(e) => isLangCode(e.target.value) && setLanguage(e.target.value)}
                >
                  {LANGUAGES.map((l) => (
                    <option key={l.code} value={l.code}>
                      {l.native === l.english ? l.english : `${l.native} · ${l.english}`}
                    </option>
                  ))}
                </select>
              </div>
              <div className="btn-row">
                <button type="submit" className="btn btn-primary" disabled={!nameOk || !profileChanged || saving}>
                  {saving ? 'Saving…' : 'Save changes'}
                </button>
              </div>
            </form>
          </section>

          {onEasyChange && (
            <EasySettings user={user} easy={easy} onEasyChange={onEasyChange} onOpenSchedules={onOpenSchedules} />
          )}

          <section className="card settings-card" aria-labelledby={`${ids}-prefs`}>
            <h2 className="card-title" id={`${ids}-prefs`}>
              Defaults on this device
            </h2>
            <div className="settings-row settings-themes">
              <div>
                <p className="settings-label">Theme</p>
                <p className="muted small">Colours the whole app, the logo too.</p>
              </div>
              <div className="settings-seg" role="radiogroup" aria-label="Theme">
                {(Object.keys(COLOURS) as Colour[]).map((colour) => (
                  <button
                    key={colour}
                    type="button"
                    role="radio"
                    aria-checked={colour === theme.colour}
                    className={`settings-seg-btn${colour === theme.colour ? ' on' : ''}`}
                    onClick={() => onThemeChange({ ...theme, colour })}
                  >
                    <span className={`theme-dot ${colour}`} aria-hidden="true" /> {COLOURS[colour].label}
                  </button>
                ))}
              </div>
            </div>
            <div className="settings-row">
              <div>
                <p className="settings-label">Dark or light</p>
                <p className="muted small">Every theme has both.</p>
              </div>
              <div className="settings-seg" role="radiogroup" aria-label="Dark or light">
                {(
                  [
                    ['dark', 'Dark', <MoonIcon key="m" width={16} height={16} />],
                    ['light', 'Light', <SunIcon key="s" width={16} height={16} />],
                  ] as const
                ).map(([mode, label, icon]) => (
                  <button
                    key={mode}
                    type="button"
                    role="radio"
                    aria-checked={mode === theme.mode}
                    className={`settings-seg-btn${mode === theme.mode ? ' on' : ''}`}
                    onClick={() => onThemeChange({ ...theme, mode })}
                  >
                    {icon} {label}
                  </button>
                ))}
              </div>
            </div>
            <label className="settings-row settings-switch">
              <span>
                <span className="settings-label">Roman-script captions</span>
                <span className="muted small">Show each line in English letters too, in every call.</span>
              </span>
              <input
                type="checkbox"
                checked={roman}
                onChange={(e) => {
                  setRoman(e.target.checked)
                  saveRomanPref(e.target.checked)
                }}
              />
            </label>
            <label className="settings-row settings-switch">
              <span>
                <span className="settings-label">Start calls in live mode</span>
                <span className="muted small">Talk hands-free as soon as family joins. Headphones help.</span>
              </span>
              <input
                type="checkbox"
                checked={liveDefault}
                onChange={(e) => {
                  setLiveDefault(e.target.checked)
                  saveLivePref(e.target.checked)
                }}
              />
            </label>
          </section>

        </div>
        <div className="settings-col">
          <section className="card settings-card" aria-labelledby={`${ids}-voice`}>
            <h2 className="card-title" id={`${ids}-voice`}>
              <MicIcon width={18} height={18} /> Your voice
            </h2>
            <p className="muted">
              {user.voice_id
                ? 'Family hears your words in your own cloned voice.'
                : 'No cloned voice yet. Family hears a standard Bulbul voice.'}
            </p>
            <div className="btn-row">
              <button type="button" className="btn btn-ghost" onClick={onRedoVoice}>
                {user.voice_id ? 'Record my voice again' : 'Record my voice'}
              </button>
              {user.voice_id && !confirmVoice && (
                <button type="button" className="btn btn-ghost settings-danger-link" onClick={() => setConfirmVoice(true)}>
                  Delete my cloned voice
                </button>
              )}
            </div>
            {user.voice_id && confirmVoice && (
              <div className="settings-confirm" role="group" aria-label="Confirm deleting your voice">
                <p>Delete your cloned voice from Saath and from Sarvam? You can record a new one any time.</p>
                <div className="btn-row">
                  <button type="button" className="btn btn-danger" onClick={deleteVoice} disabled={voiceBusy}>
                    {voiceBusy ? 'Deleting…' : 'Yes, delete my voice'}
                  </button>
                  <button type="button" className="btn btn-ghost" onClick={() => setConfirmVoice(false)} disabled={voiceBusy}>
                    Keep it
                  </button>
                </div>
              </div>
            )}
          </section>

          <section className="card settings-card" aria-labelledby={`${ids}-devices`}>
            <h2 className="card-title" id={`${ids}-devices`}>
              Where you are signed in
            </h2>
            {devices === null ? (
              <SkeletonGroup label="Loading…" className="settings-devices-loading">
                <ul className="settings-devices">
                  {[0, 1].map((i) => (
                    <li key={i}>
                      <span>
                        <Bone w="10em" h="1em" />
                        <Bone w="7em" h="0.8em" />
                      </span>
                      {i === 1 && <Bone w="5em" h="32px" />}
                    </li>
                  ))}
                </ul>
              </SkeletonGroup>
            ) : devices.length === 0 ? (
              <p className="muted">Only this device.</p>
            ) : (
              <ul className="settings-devices">
                {devices.map((d) => (
                  <li key={d.id}>
                    <span>
                      <span className="settings-label">
                        {d.device}
                        {d.current && <span className="settings-tag">This device</span>}
                      </span>
                      <span className="muted small">
                        {d.lastSeenAt ? `Last used ${agoText(daysSinceIso(d.lastSeenAt)) || 'recently'}` : 'Signed in'}
                      </span>
                    </span>
                    {!d.current && (
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={() => signOutDevice(d)}
                        disabled={deviceBusy !== null}
                      >
                        {deviceBusy === d.id ? 'Signing out…' : 'Sign out'}
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
            <div className="btn-row">
              <button type="button" className="btn btn-ghost" onClick={() => signOut(false)} disabled={deviceBusy !== null}>
                {deviceBusy === 'this' ? 'Signing out…' : 'Sign out'}
              </button>
              <button type="button" className="btn btn-ghost" onClick={() => signOut(true)} disabled={deviceBusy !== null}>
                {deviceBusy === 'all' ? 'Signing out…' : 'Sign out everywhere'}
              </button>
            </div>
          </section>

          <MemoryCard userId={user.id} onError={fail} />

          <CoworkCard userId={user.id} onError={fail} />

          <section className="card settings-card" aria-labelledby={`${ids}-data`}>
            <h2 className="card-title" id={`${ids}-data`}>
              Your data
            </h2>
            <p className="muted">
              A JSON file of everything you made in Saath and everything sent to you: calls, your words, notes, letters,
              wishes, nicknames and dates. Other people appear by name only.
            </p>
            <div className="btn-row">
              <button type="button" className="btn btn-ghost" onClick={download} disabled={exporting}>
                {exporting ? 'Preparing…' : 'Download my data'}
              </button>
            </div>
            <label className="settings-row settings-switch">
              <span>
                <span className="settings-label">Anonymous usage counts</span>
                <span className="muted small">
                  {noTrack
                    ? 'Off: your browser asks sites not to track, so Saath counts nothing.'
                    : 'Counts which screens open, with no name, ID or address attached.'}
                </span>
              </span>
              <input
                type="checkbox"
                checked={counting && !noTrack}
                disabled={noTrack}
                onChange={(e) => {
                  setCounting(e.target.checked)
                  setAnalyticsOptOut(!e.target.checked)
                }}
              />
            </label>
            {onOpenPage && (
              <div className="btn-row">
                <button type="button" className="btn-link" onClick={() => onOpenPage('privacy')}>
                  Privacy policy
                </button>
                <button type="button" className="btn-link" onClick={() => onOpenPage('terms')}>
                  Terms of use
                </button>
              </div>
            )}
          </section>

          <section className="card settings-card settings-delete" aria-labelledby={`${ids}-delete`}>
            <h2 className="card-title" id={`${ids}-delete`}>
              Delete my account
            </h2>
            <p>This can’t be undone.</p>
            <details>
              <summary>See what is removed, or delete it</summary>
              <ul className="settings-list">
                {DELETE_REMOVES.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
              <p className="muted">{DELETE_KEEPS}</p>
              <form className="settings-form" onSubmit={deleteAccount}>
                <div className="field">
                  <label htmlFor={`${ids}-confirm`}>
                    Type <strong className="mono">{DELETE_WORD}</strong> to confirm
                  </label>
                  <input
                    id={`${ids}-confirm`}
                    className="input mono"
                    value={typed}
                    autoComplete="off"
                    spellCheck={false}
                    onChange={(e) => setTyped(e.target.value)}
                  />
                </div>
                <div className="btn-row">
                  <button
                    type="submit"
                    className="btn btn-danger"
                    disabled={typed.trim().toUpperCase() !== DELETE_WORD || deleting}
                  >
                    {deleting ? 'Deleting…' : 'Delete my account'}
                  </button>
                </div>
              </form>
            </details>
          </section>
        </div>
      </div>
      <nav className="settings-help" aria-label="Help">
        <button type="button" className="btn btn-ghost" data-nav="guide" onClick={() => onOpenPage?.('guide')}>Guide</button>
        <button type="button" className="btn btn-ghost" data-nav="faq" onClick={() => onOpenPage?.('faq')}>FAQ</button>
      </nav>
    </div>
  )
}
