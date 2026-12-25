import { useId, useRef, useState, type FormEvent } from 'react'
import { describeError, type User } from '../lib/api'
import { familyApi, type NoteTarget, type VoiceNote } from '../lib/familyApi'
import { htmlLang, nativeName } from '../lib/languages'
import '../family-extras.css'

export const NOTE_TEXT_MAX = 500

/** Type a note instead of speaking it. They still hear it, in their language. */
export function TypeNote({
  user,
  to,
  onSent,
  onError,
}: {
  user: User
  to: NoteTarget
  onSent: (note: VoiceNote) => void
  onError: (message: string | null) => void
}) {
  const id = useId()
  const [text, setText] = useState('')
  const [sending, setSending] = useState(false)
  const tried = useRef({ text: '', key: '' })

  const send = async (e: FormEvent) => {
    e.preventDefault()
    if (sending || !text.trim()) return
    setSending(true)
    onError(null)
    const words = text.trim()
    if (tried.current.text !== words) tried.current = { text: words, key: crypto.randomUUID() }
    try {
      onSent(await familyApi.sendTypedNote(user.id, to.user.id, words, tried.current.key, to.replyToId ?? null))
    } catch (err) {
      onError(describeError(err))
      setSending(false)
    }
  }

  return (
    <form className="type-note" onSubmit={(e) => void send(e)}>
      <label htmlFor={id}>
        Type in your language. {to.displayName} hears it read aloud in{' '}
        <span lang={htmlLang(to.user.language)}>{nativeName(to.user.language)}</span>
        {user.voice_id ? ', in your voice.' : '.'}
      </label>
      <textarea
        id={id}
        className="input"
        rows={4}
        maxLength={NOTE_TEXT_MAX}
        value={text}
        readOnly={sending}
        autoFocus
        lang={htmlLang(user.language)}
        aria-describedby={`${id}-count`}
        onChange={(e) => setText(e.target.value)}
      />
      <div className="type-note-foot">
        <span id={`${id}-count`} className="faint mono">
          {text.length} / {NOTE_TEXT_MAX}
        </span>
        <button type="submit" className="btn btn-primary" disabled={sending || !text.trim()}>
          {sending ? 'Making it heard…' : `Send to ${to.displayName}`}
        </button>
      </div>
    </form>
  )
}
