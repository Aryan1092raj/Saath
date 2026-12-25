import type { ReactNode } from 'react'

export function Notice({
  kind = 'error',
  children,
  onClose,
  onRetry,
  retryLabel = 'Try again',
  busy = false,
}: {
  kind?: 'error' | 'info' | 'ok'
  children: ReactNode
  onClose?: () => void
  /** Shows a "Try again" button, for a load that failed. */
  onRetry?: () => void
  retryLabel?: string
  /** While a retry is running, its button is disabled. */
  busy?: boolean
}) {
  return (
    <div className={`notice ${kind === 'info' ? '' : kind}`} role={kind === 'error' ? 'alert' : 'status'}>
      <p>{children}</p>
      {onRetry && (
        <button type="button" className="notice-retry" onClick={onRetry} disabled={busy}>
          {busy ? 'Trying…' : retryLabel}
        </button>
      )}
      {onClose && (
        <button type="button" className="notice-close" onClick={onClose} aria-label="Dismiss">
          ×
        </button>
      )}
    </div>
  )
}
