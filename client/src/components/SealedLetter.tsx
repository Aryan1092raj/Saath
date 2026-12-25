import type { Letter } from '../lib/careApi'
import { Avatar } from './Avatar'
import { openDayText } from './OpenOnPicker'
import '../family-extras.css'

/** A letter in the inbox that waits for its day. The server sends no words for it yet. */
export function SealedLetter({ letter }: { letter: Letter }) {
  const name = letter.sender?.name ?? 'someone'
  return (
    <li className="letter sealed-letter">
      <Avatar name={name} them />
      <span className="letter-who">
        <strong>A sealed letter from {name}</strong>
        <span className="muted">Opens on {openDayText(letter.opensAt)}</span>
      </span>
      <svg width="40" height="30" viewBox="0 0 40 30" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
        <rect x="1.5" y="1.5" width="37" height="27" rx="4" />
        <path d="m3 4 17 13L37 4" strokeLinejoin="round" />
        <circle className="sealed-wax" cx="20" cy="17" r="5.5" />
      </svg>
    </li>
  )
}
