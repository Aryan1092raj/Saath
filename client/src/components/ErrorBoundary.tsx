import { Component, type ErrorInfo, type ReactNode } from 'react'
import { Mark } from './Mark'
import { track } from '../lib/analytics'

/** A short code to quote when reporting the problem; the console has the same code. */
export function newErrorId(): string {
  const bytes = new Uint8Array(4)
  globalThis.crypto?.getRandomValues?.(bytes)
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
  return (hex === '00000000' ? Math.random().toString(16).slice(2, 10) : hex).toUpperCase()
}

type State = { errorId: string | null }

/**
 * The last line of defence: if a screen throws while drawing, show a calm page with a
 * reload button instead of a blank one. The error details go to the console only.
 */
export class ErrorBoundary extends Component<{ children: ReactNode; onReload?: () => void }, State> {
  state: State = { errorId: null }

  static getDerivedStateFromError(): State {
    return { errorId: newErrorId() }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error(`Saath error ${this.state.errorId}:`, error, info.componentStack ?? '')
    track('app_error')
  }

  reload = () => {
    if (this.props.onReload) this.props.onReload()
    else window.location.reload()
  }

  render() {
    const { errorId } = this.state
    if (!errorId) return this.props.children
    return (
      <main className="crash" role="alert" aria-labelledby="crash-title">
        <div className="crash-card card">
          <Mark size={48} />
          <p className="eyebrow">Something broke</p>
          <h1 className="h1" id="crash-title">
            Saath hit a problem it didn’t expect.
          </h1>
          <p className="muted">
            Reloading usually fixes it. Your calls, notes and letters are kept on the server, not in this page. If it
            keeps happening, mention this code when you report it:
          </p>
          <p className="crash-id mono">
            Error <strong>{errorId}</strong>
          </p>
          <div className="btn-row center">
            <button type="button" className="btn btn-primary" onClick={this.reload}>
              Reload Saath
            </button>
            <a className="btn btn-ghost" href="/">
              Go home
            </a>
          </div>
        </div>
      </main>
    )
  }
}
