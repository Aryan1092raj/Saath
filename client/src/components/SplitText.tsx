import { useEffect, useState, type ReactNode } from 'react'

/** A piece of a split headline: plain text, or a highlighted word (`em`). */
export type SplitPart = string | { em: string; className?: string }

/** Graphemes, so a letter with a combining mark (or an Indic conjunct) stays whole. */
export function graphemes(text: string): string[] {
  const Seg = (Intl as { Segmenter?: typeof Intl.Segmenter }).Segmenter
  if (Seg) return [...new Seg(undefined, { granularity: 'grapheme' }).segment(text)].map((s) => s.segment)
  return [...text]
}

const played = new Set<string>()

/** Whether a headline with this id has already played this session. */
export function hasPlayed(id: string): boolean {
  return played.has(id)
}

/** For tests. */
export function resetSplitPlays(): void {
  played.clear()
}

/**
 * A headline whose letters rise and turn into place one after another, once
 * per session. Screen readers get the sentence whole (the letters are
 * aria-hidden); words never break mid-word. Highlighted words carry
 * `data-text` so CSS can run a shimmer across them on hover.
 */
export function SplitText({ id, parts }: { id: string; parts: SplitPart[] }) {
  const full = parts.map((p) => (typeof p === 'string' ? p : p.em)).join('')
  // Marked on commit, not in render, so StrictMode's double render still animates.
  const [animate] = useState(() => !played.has(id))
  useEffect(() => {
    played.add(id)
  }, [id])
  let i = 0

  const word = (w: string, key: string) => (
    <span className="split-word" key={key}>
      {graphemes(w).map((ch, k) => (
        <span className="split-ch" key={k} style={{ ['--i' as string]: i++ }}>
          {ch}
        </span>
      ))}
    </span>
  )

  const words = (text: string, key: string): ReactNode[] =>
    text.split(/(\s+)/).map((w, k) => (/^\s+$/.test(w) ? ' ' : w ? word(w, `${key}-${k}`) : null))

  return (
    <>
      <span className="sr-only">{full}</span>
      <span className={`split${animate ? '' : ' split-static'}`} aria-hidden="true">
        {parts.map((p, k) =>
          typeof p === 'string' ? (
            words(p, String(k))
          ) : (
            <em className={`shimmer${p.className ? ` ${p.className}` : ''}`} data-text={p.em} key={k}>
              {words(p.em, `e${k}`)}
            </em>
          ),
        )}
      </span>
    </>
  )
}
