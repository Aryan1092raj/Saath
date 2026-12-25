import { useId, useMemo, useState, type ReactNode } from 'react'
import { BackIcon } from '../components/Icons'
import { EmptyArtOnly } from '../components/EmptyState'
import { FAQ, matchesQuery, type FaqBlock } from './faqData'
import { prefersReducedMotion } from '../three/support'
import '../pages.css'

function Highlight({ text, query }: { text: string; query: string }) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  if (words.length === 0) return <>{text}</>
  const escaped = words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  const parts = text.split(new RegExp(`(${escaped.join('|')})`, 'gi'))
  return (
    <>
      {parts.map((p, i) => (i % 2 === 1 ? <mark key={i}>{p}</mark> : p))}
    </>
  )
}

export function Answer({ blocks }: { blocks: FaqBlock[] }) {
  return (
    <>
      {blocks.map((b, i) =>
        typeof b === 'string' ? (
          <p key={i}>{b}</p>
        ) : (
          <ul key={i}>
            {b.map((li) => (
              <li key={li}>{li}</li>
            ))}
          </ul>
        ),
      )}
    </>
  )
}

function SearchIcon() {
  return (
    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
      <circle cx="11" cy="11" r="7" />
      <path d="m20 20-3.5-3.5" />
    </svg>
  )
}

/** Questions and answers, grouped, searchable, as an accordion. */
export function Faq({ onClose, onOpenGuide }: { onClose: () => void; onOpenGuide: () => void }) {
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState<Set<string>>(() => new Set())
  const uid = useId()
  const searchId = `${uid}-search`

  const sections = useMemo(
    () =>
      FAQ.map((s) => ({ ...s, items: s.items.filter((it) => matchesQuery(it, query)) })).filter(
        (s) => s.items.length > 0,
      ),
    [query],
  )
  const count = sections.reduce((n, s) => n + s.items.length, 0)
  const allIds = sections.flatMap((s) => s.items.map((it) => `${s.id}.${it.id}`))
  const allOpen = allIds.length > 0 && allIds.every((id) => open.has(id))

  const onSearch = (value: string) => {
    setQuery(value)
    // A narrow search opens its few answers so they can be read straight away.
    const hits = FAQ.flatMap((s) => s.items.filter((it) => matchesQuery(it, value)).map((it) => `${s.id}.${it.id}`))
    setOpen(new Set(value.trim() && hits.length <= 3 ? hits : []))
  }

  const toggle = (id: string) =>
    setOpen((cur) => {
      const next = new Set(cur)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })

  const jump = (sectionId: string) => {
    const section = document.getElementById(`${uid}-${sectionId}`)
    section?.scrollIntoView?.({ behavior: prefersReducedMotion() ? 'auto' : 'smooth', block: 'start' })
    // Keyboard and screen reader users land in the section too, not just the screen.
    section?.querySelector<HTMLButtonElement>('.faq-item button')?.focus({ preventScroll: true })
  }

  let status: ReactNode = null
  if (query.trim()) status = count === 0 ? 'No answers match' : `${count} ${count === 1 ? 'answer' : 'answers'}`

  return (
    <div className="faq">
      <header className="faq-head">
        <button type="button" className="btn-link back" onClick={onClose}>
          <BackIcon width={16} height={16} /> Back
        </button>
        <div className="faq-head-row">
          <div className="faq-head-text">
            <p className="eyebrow rise">Help · FAQ</p>
            <h1 className="h1 rise" style={{ ['--d' as string]: '0.04s' }}>
              Questions,{' '}
              <em className="shimmer" data-text="answered">
                answered
              </em>
              .
            </h1>
          </div>
          <div className="faq-search rise" role="search" style={{ ['--d' as string]: '0.08s' }}>
            <label htmlFor={searchId} className="sr-only">
              Search questions
            </label>
            <SearchIcon />
            <input
              id={searchId}
              type="search"
              className="input"
              placeholder="Search questions"
              value={query}
              onChange={(e) => onSearch(e.target.value)}
              autoComplete="off"
              enterKeyHint="search"
            />
            <span className="faq-status mono" aria-live="polite">
              {status}
            </span>
          </div>
        </div>
      </header>

      <div className="faq-layout">
        <nav className="faq-nav" aria-label="FAQ sections">
          <ul>
            {sections.map((s) => (
              <li key={s.id}>
                <button type="button" onClick={() => jump(s.id)}>
                  <span>{s.title}</span>
                  <span className="mono faint">{String(s.items.length).padStart(2, '0')}</span>
                </button>
              </li>
            ))}
          </ul>
          <button type="button" className="btn btn-ghost btn-sm faq-guide-btn" onClick={onOpenGuide}>
            How Saath works
          </button>
        </nav>

        <div className="faq-main">
          {count > 0 && (
            <div className="faq-tools">
              <button
                type="button"
                className="btn-link"
                onClick={() => setOpen(allOpen ? new Set() : new Set(allIds))}
              >
                {allOpen ? 'Collapse all' : 'Expand all'}
              </button>
            </div>
          )}

          {count === 0 && (
            <div className="card faq-empty">
              <EmptyArtOnly />
              <p>
                Nothing matches “<strong>{query.trim()}</strong>”. Try one word, like <em>voice</em> or <em>sound</em>.
              </p>
              <div className="btn-row">
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => onSearch('')}>
                  Clear search
                </button>
                <button type="button" className="btn btn-ghost btn-sm" onClick={onOpenGuide}>
                  Open the guide
                </button>
              </div>
            </div>
          )}

          {sections.map((s) => (
            <section key={s.id} className="faq-section" id={`${uid}-${s.id}`} aria-labelledby={`${uid}-${s.id}-h`}>
              <h2 className="faq-section-title mono draw-line" id={`${uid}-${s.id}-h`} data-reveal>
                {s.title}
              </h2>
              <div className="faq-list">
                {s.items.map((it) => {
                  const id = `${s.id}.${it.id}`
                  const isOpen = open.has(id)
                  const btnId = `${uid}-${s.id}-${it.id}-q`
                  const panelId = `${uid}-${s.id}-${it.id}-a`
                  return (
                    <div className={`faq-item${isOpen ? ' open' : ''}`} key={it.id}>
                      <h3>
                        <button
                          type="button"
                          id={btnId}
                          aria-expanded={isOpen}
                          aria-controls={panelId}
                          data-cursor={isOpen ? 'Close' : 'Open'}
                          onClick={() => toggle(id)}
                        >
                          <span>
                            <Highlight text={it.q} query={query} />
                          </span>
                          <span className="faq-chev" aria-hidden="true" />
                        </button>
                      </h3>
                      <div className="faq-answer" id={panelId} role="region" aria-labelledby={btnId} hidden={!isOpen}>
                        <Answer blocks={it.a} />
                      </div>
                    </div>
                  )
                })}
              </div>
            </section>
          ))}

          <div className="faq-foot card">
            <p className="muted">New here? The guide walks through a call in five short steps.</p>
            <button type="button" className="btn btn-primary btn-sm" onClick={onOpenGuide}>
              Open the guide
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
