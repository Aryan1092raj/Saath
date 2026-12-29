import { SARVAM_PRODUCTS } from './WelcomeLanding'

type Use = { does: string; where: string }

/** What each product does in Saath and where to see it, in the order a call meets them. */
const GROUPS: { title: string; about: string; uses: Record<string, Use> }[] = [
  {
    title: 'One spoken line, start to finish',
    about: 'Every turn of a call goes through these. Without Sarvam there is no call.',
    uses: {
      'Saaras v4': { does: 'Writes down what you said. In live mode it listens while you talk.', where: 'Any call' },
      'Language Identification': { does: 'Notices when you switch to another language in the middle of a call.', where: 'Any call' },
      'DeepSeek V4.1 Flash on Sarvam': { does: 'Translates your line with the last three turns in view, so it follows the talk.', where: 'Any call' },
      'Sarvam-Translate': { does: 'Translates notes and letters. Steps in for a call when the chat models are slow or busy.', where: 'Voice notes, Letters' },
      'Instant Voice Cloning': { does: 'Reads the translation out in your own voice, if you recorded it.', where: 'Settings, Your voice' },
      'Bulbul v4 Flash': { does: 'Reads the translation out in a clear standard voice when there is no recording.', where: 'Any call' },
    },
  },
  {
    title: 'When the call ends',
    about: 'The call turns into something you can use next time.',
    uses: {
      'Sarvam 105B': { does: 'Writes the call memory, what to ask next time, wishes and the monthly recap. Runs Ask Saath.', where: 'After a call, Memory book' },
      'Sarvam Prism': { does: 'Judges if a health worry, a low mood or a promise came up. Checks what Dost says.', where: 'Family, Care' },
    },
  },
  {
    title: 'Between calls',
    about: 'Small ways to stay close when nobody has time to talk.',
    uses: {
      'Sarvam Dictate': { does: 'Turns a letter you speak into clean text.', where: 'Letters, Write a letter' },
      Mayura: { does: 'Puts a wish in their language, in the tone you pick.', where: 'Letters, Wishes' },
      'Voice Agents': { does: 'Runs the hands-free call with Dost, our AI friend.', where: 'Call Dost' },
      'Sarvam Vision': { does: 'Reads the words in a photo so each person sees them in their language.', where: 'In a call, More' },
      Transliteration: { does: 'Shows each line in English letters too.', where: 'Settings, Roman-script captions' },
    },
  },
]

export function HowSarvam() {
  return (
    <article className="legal sarvam-page">
      <header className="legal-head">
        <h1 className="h1">How Saath uses Sarvam</h1>
        <p className="lede">{SARVAM_PRODUCTS.length} Sarvam services, what each one does here and where you can see it.</p>
      </header>
      {GROUPS.map((g) => (
        <section className="sarvam-group" key={g.title} aria-label={g.title}>
          <h2 className="h2">{g.title}</h2>
          <p className="muted">{g.about}</p>
          <ul className="sarvam-list">
            {Object.entries(g.uses).map(([name, use]) => (
              <li key={name}>
                <strong>{name}</strong>
                <span>{use.does}</span>
                <small>See it in: {use.where}</small>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </article>
  )
}
