import type { ComponentProps, PointerEvent as ReactPointerEvent, ReactNode } from 'react'
import { LANGUAGES, htmlLang } from '../lib/languages'
import { ArrowIcon, FlameIcon, MemoryIcon, MicIcon, NoteIcon, ShieldIcon, SparkIcon, SpeakerIcon, TranslateIcon, WaveIcon } from '../components/Icons'
import { PhotoIcon } from '../components/ShareCard'
import { Sparkle } from '../components/Decor'
import { TurnDiagram } from '../components/TurnDiagram'
import { Answer } from './Faq'
import { FAQ } from './faqData'
import '../landing.css'

/** The three steps of a turn, in the order they happen. */
export const HOW_STEPS: { title: string; text: string; tag: string; icon: ReactNode }[] = [
  {
    title: 'Speak',
    text: 'Hold the button and talk in your own language, up to 30 seconds a turn. Mixing in English is fine.',
    tag: 'Saaras v4',
    icon: <MicIcon />,
  },
  {
    title: 'Sarvam translates',
    text: 'Your words are written down, then put into their language. If you switch languages mid-call, Saath notices.',
    tag: 'Sarvam-Translate',
    icon: <TranslateIcon />,
  },
  {
    title: 'They hear you, in your voice',
    text: 'The translation is read out in your cloned voice, or a clear standard one. Their answer comes back the same way.',
    tag: 'Bulbul v4 · voice clone',
    icon: <SpeakerIcon />,
  },
]

export const FEATURES: { title: string; text: string; tag: string; icon: ReactNode }[] = [
  {
    title: 'Your voice, with your consent',
    text: 'Read a short script for 12 seconds and tick the consent box. Your cloned voice only ever speaks your own words.',
    tag: 'Instant Voice Cloning',
    icon: <ShieldIcon />,
  },
  {
    title: 'Live translated calls',
    text: 'Share a six-letter code and talk. Hold to talk, or switch on Live and just speak. Every turn shows what was said and its translation.',
    tag: 'Saaras v4 + Sarvam-Translate',
    icon: <WaveIcon />,
  },
  {
    title: 'Call memory and next-call ideas',
    text: 'When you hang up, Saath writes a short memory of the call and a few things to ask about next time.',
    tag: 'Sarvam 105B',
    icon: <MemoryIcon />,
  },
  {
    title: 'Translated voice notes',
    text: 'Busy? Leave a note. They hear it in their language, in your voice, and can reply with one of their own.',
    tag: 'Your voice or Bulbul v4',
    icon: <NoteIcon />,
  },
  {
    title: 'Photos, read aloud',
    text: 'Share a recipe, a letter or a notice during a call. Saath reads it and says it in their language.',
    tag: 'Sarvam Vision',
    icon: <PhotoIcon />,
  },
  {
    title: 'Voice letters',
    text: 'Some things need more than a call. Speak for up to five minutes; it arrives neatly written, in their language.',
    tag: 'Sarvam Dictate',
    icon: <NoteIcon />,
  },
  {
    title: 'Wishes in your voice',
    text: 'Birthdays and festivals: Saath writes a warm wish from your recent calls and they hear it in your voice.',
    tag: 'Sarvam 105B + Mayura',
    icon: <SparkIcon />,
  },
  {
    title: 'A family memory book',
    text: 'Calls, notes, letters, photos and wishes, month by month, with a short recap read aloud in your language.',
    tag: 'Sarvam 105B + Bulbul v4',
    icon: <MemoryIcon />,
  },
  {
    title: 'Care notes and streaks',
    text: 'A gentle reminder when someone mentions their health or a promise, and a dot for every week you call.',
    tag: 'Sarvam Prism',
    icon: <FlameIcon />,
  },
]

export const SARVAM_PRODUCTS: { name: string; role: string }[] = [
  { name: 'Saaras v4', role: 'speech to text' },
  { name: 'Sarvam-Translate', role: 'translation' },
  { name: 'DeepSeek V4.1 Flash on Sarvam', role: 'translation that follows the talk' },
  { name: 'Language Identification', role: 'which language you spoke' },
  { name: 'Transliteration', role: 'Roman-script captions' },
  { name: 'Instant Voice Cloning', role: 'your own voice' },
  { name: 'Bulbul v4 Flash', role: 'the standard voice' },
  { name: 'Sarvam 105B', role: 'call memory, wishes, recaps' },
  { name: 'Sarvam Vision', role: 'reads shared photos' },
  { name: 'Sarvam Prism', role: 'care notes after a call' },
  { name: 'Sarvam Dictate', role: 'voice letters' },
  { name: 'Mayura', role: 'wishes in their language' },
]

/** The questions people ask before they sign up; the rest are on the FAQ page. */
const LANDING_QUESTIONS = ['what', 'need', 'languages', 'why-voice', 'sent-to-sarvam']
const landingFaq = FAQ.flatMap((s) => s.items).filter((it) => LANDING_QUESTIONS.includes(it.id))

const NUMBER_WORDS = ['Zero', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve']
const productCount = NUMBER_WORDS[SARVAM_PRODUCTS.length] ?? String(SARVAM_PRODUCTS.length)

/** A soft glow that follows the cursor across the feature cards (CSS does the drawing). */
function spotlight(e: ReactPointerEvent<HTMLElement>) {
  if (e.pointerType !== 'mouse') return
  const card = (e.target as Element).closest<HTMLElement>('.feature')
  if (!card) return
  const r = card.getBoundingClientRect()
  card.style.setProperty('--mx', `${Math.round(e.clientX - r.left)}px`)
  card.style.setProperty('--my', `${Math.round(e.clientY - r.top)}px`)
}

function SectionHead({ id, eyebrow, title, children }: { id: string; eyebrow: string; title: ReactNode; children?: ReactNode }) {
  return (
    <header className="landing-head" data-reveal>
      <p className="eyebrow">{eyebrow}</p>
      <h2 className="landing-title draw-line" id={id}>
        {title}
      </h2>
      {children && <p className="lede">{children}</p>}
    </header>
  )
}

/**
 * Everything under the Welcome hero: how a turn works, the languages, the
 * features, the Sarvam products behind them and a last nudge back to the form.
 */
export function WelcomeLanding({ onStart, sample }: { onStart: () => void } & ComponentProps<typeof TurnDiagram>) {
  return (
    <div className="landing">
      <section className="landing-block landing-how" id="how" aria-labelledby="how-title">
        <SectionHead id="how-title" eyebrow="How Saath works" title="Three steps, every turn">
          You talk the way you always do. Saath carries it across.
        </SectionHead>
        <TurnDiagram sample={sample} />
        <ol className="how-steps">
          {HOW_STEPS.map((s, i) => (
            <li className="how-step" key={s.title} data-reveal style={{ ['--d' as string]: '0s', ['--rv-d' as string]: `${i * 90}ms` }}>
              <span className="how-icon" aria-hidden="true">
                {s.icon}
              </span>
              <span className="how-num mono" aria-hidden="true">
                0{i + 1}
              </span>
              <h3 className="h2">{s.title}</h3>
              <p className="muted">{s.text}</p>
              <span className="how-tag mono">{s.tag}</span>
            </li>
          ))}
        </ol>
      </section>

      <section className="landing-block landing-langs" aria-labelledby="langs-title">
        <SectionHead id="langs-title" eyebrow="11 languages" title="Pick any two. Each of you speaks your own." />
        <div className="marquee" data-reveal>
          <ul className="marquee-track" aria-label="Supported languages">
            {LANGUAGES.map((l) => (
              <li key={l.code} className="lang-pill">
                <span lang={htmlLang(l.code)}>{l.native}</span>
                {l.native !== l.english && <small>{l.english}</small>}
              </li>
            ))}
          </ul>
          {/* A second copy makes the loop seamless; screen readers skip it. */}
          <ul className="marquee-track" aria-hidden="true">
            {LANGUAGES.map((l) => (
              <li key={l.code} className="lang-pill">
                <span lang={htmlLang(l.code)}>{l.native}</span>
                {l.native !== l.english && <small>{l.english}</small>}
              </li>
            ))}
          </ul>
        </div>
      </section>

      <section className="landing-block landing-features" aria-labelledby="features-title">
        <SectionHead id="features-title" eyebrow="What you get" title="Made for the people you call most" />
        <ul className="feature-grid" onPointerMove={spotlight}>
          {FEATURES.map((f, i) => (
            <li className="feature" key={f.title} data-reveal style={{ ['--d' as string]: '0s', ['--rv-d' as string]: `${(i % 3) * 70}ms` }}>
              <span className="feature-icon" aria-hidden="true">
                {f.icon}
              </span>
              <h3 className="h2">{f.title}</h3>
              <p className="muted">{f.text}</p>
              <span className="feature-tag mono">{f.tag}</span>
            </li>
          ))}
        </ul>
      </section>

      <section className="landing-block landing-sarvam" aria-labelledby="sarvam-title">
        <SectionHead id="sarvam-title" eyebrow="Powered by Sarvam AI" title={`${productCount} Sarvam models behind Saath`}>
          Speech, translation, voice, reading and memory, all made for Indian languages.
        </SectionHead>
        <ul className="sarvam-chips">
          {SARVAM_PRODUCTS.map((p, i) => (
            <li className="sarvam-chip" key={p.name} data-reveal style={{ ['--d' as string]: '0s', ['--rv-d' as string]: `${i * 40}ms` }}>
              <strong>{p.name}</strong>
              <span className="mono">{p.role}</span>
            </li>
          ))}
        </ul>
      </section>

      <section className="landing-block" aria-labelledby="landing-faq-title">
        <SectionHead id="landing-faq-title" eyebrow="FAQ" title="Questions families ask first" />
        <div className="faq-list">
          {landingFaq.map((it) => (
            <details className="faq-item" key={it.id}>
              <summary>
                {it.q}
                <span className="faq-chev" aria-hidden="true" />
              </summary>
              <div className="faq-answer">
                <Answer blocks={it.a} />
              </div>
            </details>
          ))}
        </div>
        <a className="btn btn-ghost landing-faq-all" href="#faq">
          See all questions
        </a>
      </section>

      <section className="landing-block landing-cta" aria-labelledby="cta-title" data-reveal>
        <Sparkle size={22} className="cta-spark a" />
        <Sparkle size={14} className="cta-spark b" />
        <h2 className="landing-title" id="cta-title">
          Someone is waiting to hear{' '}
          <em className="shimmer" data-text="your">
            your
          </em>{' '}
          voice.
        </h2>
        <p className="lede">It takes a name, a language and, if you like, 12 seconds of your voice.</p>
        <button type="button" className="btn btn-primary btn-lg" onClick={onStart} data-magnetic="0.35">
          Start with your name <ArrowIcon />
        </button>
      </section>
    </div>
  )
}
