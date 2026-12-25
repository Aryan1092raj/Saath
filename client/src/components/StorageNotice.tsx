import { useId, useState } from 'react'
import { analyticsOptedOut, browserSaysNoTracking, setAnalyticsOptOut } from '../lib/analytics'

const SEEN_KEY = 'saath.storageNotice'

function storage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

export function storageNoticeSeen(): boolean {
  return storage()?.getItem(SEEN_KEY) === '1'
}

/**
 * A small, non-blocking note about what Saath keeps on this device, shown until dismissed.
 * Saath uses only essential local storage (the sign-in, choices) and anonymous usage
 * counts, which can be turned off here or in Settings.
 */
export function StorageNotice({ onOpenPrivacy }: { onOpenPrivacy: () => void }) {
  const id = useId()
  const [open, setOpen] = useState(() => !storageNoticeSeen())
  const [counting, setCounting] = useState(() => !analyticsOptedOut())
  if (!open) return null
  const dnt = browserSaysNoTracking()

  const dismiss = () => {
    try {
      storage()?.setItem(SEEN_KEY, '1')
    } catch {
      /* storage blocked: the note shows again next visit */
    }
    setOpen(false)
  }

  return (
    <aside className="storage-notice" aria-labelledby={`${id}-t`}>
      <p id={`${id}-t`}>
        <strong>Saath stores your sign-in on this device.</strong> No ad or tracking cookies.
      </p>
      {dnt ? (
        <p className="muted small">Your browser asks sites not to track, so Saath counts nothing.</p>
      ) : (
        <label className="storage-notice-opt">
          <input
            type="checkbox"
            checked={counting}
            onChange={(e) => {
              setCounting(e.target.checked)
              setAnalyticsOptOut(!e.target.checked)
            }}
          />
          <span className="muted small">Count screen views anonymously (no names or IDs)</span>
        </label>
      )}
      <div className="storage-notice-actions">
        <button type="button" className="btn-link" onClick={onOpenPrivacy}>
          Privacy policy
        </button>
        <button type="button" className="btn btn-ghost btn-sm" onClick={dismiss}>
          Got it
        </button>
      </div>
    </aside>
  )
}
