import { useEffect, useState } from 'react'

function online(): boolean {
  return typeof navigator === 'undefined' || navigator.onLine !== false
}

/** A thin bar while the device has no connection. Calls, notes and letters need the internet. */
export function OfflineBanner() {
  const [isOnline, setOnline] = useState(online)
  useEffect(() => {
    const update = () => setOnline(online())
    window.addEventListener('online', update)
    window.addEventListener('offline', update)
    return () => {
      window.removeEventListener('online', update)
      window.removeEventListener('offline', update)
    }
  }, [])
  return (
    <div className="offline-bar" role="status" aria-live="polite">
      {!isOnline && (
        <p>
          <span className="dot warn" aria-hidden="true" /> You’re offline. Saath needs the internet for calls and messages;
          it picks up again when you’re back.
        </p>
      )}
    </div>
  )
}
