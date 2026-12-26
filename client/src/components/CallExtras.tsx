import { useRef, useState, type ReactNode } from 'react'
import { REACTIONS, type Id, type Reaction } from '../lib/api'
import type { Tone } from '../lib/group'
import { CloseIcon, KeyboardIcon, MoreIcon } from './Icons'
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

/**
 * Typing, slower voices, reactions and (as children) the photo and caption controls, around the talk button.
 * Everything but typing waits behind More. Easy mode shows it all, through CSS.
 */
export function CallExtras({
  slow,
  onSlow,
  typing,
  onTyping,
  onReact,
  disabled,
  children,
}: {
  slow: boolean
  onSlow: () => void
  typing: boolean
  /** null while the box has to stay open (no microphone) */
  onTyping: (() => void) | null
  onReact: (r: Reaction) => void
  disabled: boolean
  children?: ReactNode
}) {
  const [open, setOpen] = useState(false)
  const moreRef = useRef<HTMLButtonElement>(null)
  return (
    <div
      className="call-extras"
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || !open) return
        setOpen(false)
        moreRef.current?.focus()
      }}
    >
      {onTyping && (
        <button type="button" className="btn btn-ghost type-toggle" aria-expanded={typing} onClick={onTyping}>
          <span className="dock-ico">
            <KeyboardIcon />
          </span>
          Type
        </button>
      )}
      <button
        ref={moreRef}
        type="button"
        className="btn btn-ghost more-toggle"
        aria-expanded={open}
        aria-controls="call-more"
        onClick={() => setOpen((v) => !v)}
      >
        <span className="dock-ico">{open ? <CloseIcon /> : <MoreIcon />}</span>
        {open ? 'Close' : 'More'}
      </button>
      <div
        id="call-more"
        className="extras-more"
        data-open={open}
        // Sharing or reacting is done in one tap; the switches leave the panel open.
        onClick={(e) => {
          if ((e.target as Element).closest('button')) setOpen(false)
        }}
      >
        <div className="reactions" role="group" aria-label="Send a reaction">
          {REACTIONS.map((r) => (
            <button key={r} type="button" aria-label={`Send ${FACE[r].label}`} disabled={disabled} onClick={() => onReact(r)}>
              {FACE[r].glyph}
            </button>
          ))}
        </div>
        <label className="caption-toggle" title="Play your family's words a little slower">
          <input type="checkbox" checked={slow} onChange={onSlow} />
          <span>Slower voices</span>
        </label>
        {children}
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
