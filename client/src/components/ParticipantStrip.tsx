import type { Id, User } from '../lib/api'
import { htmlLang, nativeName } from '../lib/languages'
import type { Tone } from '../lib/group'
import { initials } from './Avatar'

export interface Participant {
  user: User
  tone: Tone
  online: boolean
  speaking: boolean
  live?: boolean
}

/**
 * Everyone in the call: a coloured avatar, the name, the language they hear, and
 * whether they are here and talking. The last chip invites more family while seats remain.
 */
export function ParticipantStrip({
  me,
  people,
  seatsLeft,
  onInvite,
  inviteOpen = false,
}: {
  me: Id
  people: Participant[]
  seatsLeft: number
  onInvite?: () => void
  inviteOpen?: boolean
}) {
  return (
    <ul className="people-strip" aria-label="People in this call">
      {people.map((p) => {
        const mine = String(p.user.id) === String(me)
        const state = p.speaking ? 'speaking' : p.online ? 'here' : 'away'
        return (
          <li
            key={String(p.user.id)}
            className={`person${p.speaking ? ' speaking' : ''}${p.online ? '' : ' away'}`}
            data-tone={p.tone}
          >
            <span className="person-avatar" aria-hidden="true">
              {initials(p.user.name)}
              <span className={`presence${p.online ? ' on' : ''}`} />
            </span>
            <span className="person-text">
              <span className="person-name">
                {mine ? 'You' : p.user.name}
                {p.live && <span className="person-live">live</span>}
              </span>
              <span className="person-lang" lang={htmlLang(p.user.language)}>
                {nativeName(p.user.language)}
              </span>
            </span>
            <span className="sr-only">
              {state === 'speaking' ? ', speaking' : state === 'here' ? ', in the call' : ', not connected'}
            </span>
          </li>
        )
      })}
      {seatsLeft > 0 && onInvite && (
        <li className="person person-add">
          <button type="button" className="person-invite" onClick={onInvite} aria-expanded={inviteOpen}>
            <span className="person-avatar" aria-hidden="true">
              +
            </span>
            <span className="person-text">
              <span className="person-name">Invite</span>
              <span className="person-lang">
                {seatsLeft} seat{seatsLeft === 1 ? '' : 's'} left
              </span>
            </span>
          </button>
        </li>
      )}
    </ul>
  )
}
