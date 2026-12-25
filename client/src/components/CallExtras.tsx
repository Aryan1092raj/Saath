import { REACTIONS, type Id, type Reaction } from '../lib/api'
import type { Tone } from '../lib/group'
import { htmlLang, nativeName, type LangCode } from '../lib/languages'

export const SLOW_RATE = 0.8
const SLOW_KEY = 'saath.slowVoices'

export function loadSlowPref(): boolean {
  try {
    return localStorage.getItem(SLOW_KEY) === '1'
  } catch {
    return false
  }
}

export function saveSlowPref(on: boolean): void {
  try {
    localStorage.setItem(SLOW_KEY, on ? '1' : '0')
  } catch {
    /* storage off */
  }
}

const FACE: Record<Reaction, { glyph: string; label: string }> = {
  heart: { glyph: '❤️', label: 'a heart' },
  laugh: { glyph: '😄', label: 'a laugh' },
  clap: { glyph: '👏', label: 'applause' },
  namaste: { glyph: '🙏', label: 'a namaste' },
}

/** Slower voices, typing and one-tap reactions, around the talk button. Easy mode leaves typing out. */
export function CallExtras({
  slow,
  onSlow,
  typing,
  onTyping,
  onReact,
  disabled,
}: {
  slow: boolean
  onSlow: () => void
  typing: boolean
  /** null while the box has to stay open (no microphone) */
  onTyping: (() => void) | null
  onReact: (r: Reaction) => void
  disabled: boolean
}) {
  return (
    <div className="call-extras">
      <div className="extras-side">
        <label className="caption-toggle" title="Play your family's words a little slower">
          <input type="checkbox" checked={slow} onChange={onSlow} />
          <span>
            <span aria-hidden="true">🐢</span> <span className="slow-words">Slower voices</span>
          </span>
        </label>
        {onTyping && (
          <button type="button" className="btn btn-ghost type-toggle" aria-expanded={typing} onClick={onTyping}>
            {typing ? 'Hide typing' : 'Type instead'}
          </button>
        )}
      </div>
      <div className="reactions" role="group" aria-label="Send a reaction">
        {REACTIONS.map((r) => (
          <button key={r} type="button" aria-label={`Send ${FACE[r].label}`} disabled={disabled} onClick={() => onReact(r)}>
            {FACE[r].glyph}
          </button>
        ))}
      </div>
    </div>
  )
}

export interface Pop {
  key: string
  userId: Id
  reaction: Reaction
}

export function ReactionPops({ pops, nameOf, toneOf }: { pops: Pop[]; nameOf: (id: Id) => string; toneOf: (id: Id) => Tone }) {
  return (
    <div className="reaction-pops" role="status">
      {pops.map((p) => (
        <span className="reaction-pop" data-tone={toneOf(p.userId)} key={p.key}>
          <span aria-hidden="true">{FACE[p.reaction].glyph}</span> {nameOf(p.userId)}
          <span className="sr-only"> sent {FACE[p.reaction].label}</span>
        </span>
      ))}
    </div>
  )
}

export function TypeBox({
  language,
  value,
  onChange,
  onSend,
  busy,
  disabled,
  autoFocus,
}: {
  language: LangCode
  value: string
  onChange: (v: string) => void
  onSend: () => void
  busy: boolean
  disabled: boolean
  autoFocus: boolean
}) {
  return (
    <form
      id="type-box"
      className="type-box"
      onSubmit={(e) => {
        e.preventDefault()
        if (!disabled) onSend()
      }}
    >
      <input
        className="input"
        aria-label="Type a message. Your family hears it in their language."
        placeholder={`Type in ${nativeName(language)}`}
        lang={htmlLang(language)}
        maxLength={500}
        value={value}
        readOnly={busy}
        autoFocus={autoFocus}
        onChange={(e) => onChange(e.target.value)}
      />
      <button className="btn btn-primary" disabled={disabled || busy || !value.trim()}>
        {busy ? 'Sending…' : 'Send'}
      </button>
    </form>
  )
}
