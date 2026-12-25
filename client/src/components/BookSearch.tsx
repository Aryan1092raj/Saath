import { useEffect, useRef, useState } from 'react'
import type { BookKind } from '../lib/memoryBookApi'
import '../family-extras.css'

const KINDS: [BookKind, string][] = [
  ['call', 'Calls'],
  ['note', 'Voice notes'],
  ['letter', 'Letters'],
  ['photo', 'Photos'],
  ['wish', 'Wishes'],
  ['care', 'Follow-ups'],
]

const TYPING_PAUSE_MS = 350

/** Find a moment in the memory book by its words (in either language) and by its kind. */
export function BookSearch({
  kind,
  found,
  searching,
  onQuery,
  onKind,
}: {
  kind: BookKind | null
  /** How many moments match; null while loading. */
  found: number | null
  searching: boolean
  onQuery: (q: string) => void
  onKind: (kind: BookKind | null) => void
}) {
  const [text, setText] = useState('')
  const report = useRef(onQuery)
  report.current = onQuery

  useEffect(() => {
    const t = setTimeout(() => report.current(text.trim()), TYPING_PAUSE_MS)
    return () => clearTimeout(t)
  }, [text])

  return (
    <div className="book-search" role="search">
      <input
        type="search"
        className="input"
        value={text}
        maxLength={100}
        aria-label="Search the memory book"
        placeholder="Search: mango, doctor, wedding…"
        onChange={(e) => setText(e.target.value)}
      />
      <div className="open-on-row" role="group" aria-label="Show only">
        {KINDS.map(([k, label]) => (
          <button key={k} type="button" className="extra-chip" aria-pressed={kind === k} onClick={() => onKind(kind === k ? null : k)}>
            {label}
          </button>
        ))}
      </div>
      <p className="muted book-found" role="status">
        {searching && found !== null && (found === 0 ? 'No moments match. Try another word.' : `${found} ${found === 1 ? 'moment' : 'moments'} found`)}
      </p>
    </div>
  )
}
