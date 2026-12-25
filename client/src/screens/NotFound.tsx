import { EmptyArtOnly } from '../components/EmptyState'

/** Any address the app doesn't know (the server sends the app with a 404 for these). */
export function NotFound({ path, onHome, onOpenFaq }: { path: string; onHome: () => void; onOpenFaq: () => void }) {
  return (
    <section className="lost card" aria-labelledby="lost-title">
      <EmptyArtOnly art="search" />
      <p className="eyebrow">Error 404</p>
      <h1 className="h1" id="lost-title">
        This page isn’t here
      </h1>
      <p className="muted">
        Nothing lives at <code className="mono lost-path">{path}</code>. The link may be old or mistyped. Call links look
        like <span className="mono">/?room=K7PM4Q</span>.
      </p>
      <div className="btn-row center">
        <button type="button" className="btn btn-primary" onClick={onHome}>
          Go to Saath home
        </button>
        <button type="button" className="btn btn-ghost" onClick={onOpenFaq}>
          Open the FAQ
        </button>
      </div>
    </section>
  )
}
