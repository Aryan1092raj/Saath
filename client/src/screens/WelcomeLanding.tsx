import type { ComponentProps, PointerEvent as ReactPointerEvent, ReactNode } from 'react'
import { LANGUAGES, htmlLang } from '../lib/languages'
import { ArrowIcon, MemoryIcon, MicIcon, PhoneIcon, ShieldIcon, SparkIcon, SpeakerIcon, TranslateIcon } from '../components/Icons'
import { TurnDiagram } from '../components/TurnDiagram'
import { Answer } from './Faq'
import { FAQ } from './faqData'
import '../landing.css'

/** The three steps of a turn, in the order they happen. */
export const HOW_STEPS: { title: string; text: string; icon: ReactNode }[] = [
  {
    title: 'Speak',
    text: 'Tap the button, talk in your own language, then tap again to send. Up to 30 seconds a turn. Mixing in English is fine.',
    icon: <MicIcon />,
  },
  {
    title: 'Sarvam translates',
    text: 'Your words are written down, then put into their language. If you switch languages mid-call, Saath notices.',
    icon: <TranslateIcon />,
  },
  {
    title: 'They hear you, in your voice',
    text: 'The translation is read out in your cloned voice, or a clear standard one. Their answer comes back the same way.',
    icon: <SpeakerIcon />,
  },
]

export const FEATURES: { title: string; text: string; icon: ReactNode }[] = [
  {
    title: 'Your voice with your consent',
    text: 'Choose whether Saath uses a voice made from your recording.',
    icon: <ShieldIcon />,
  },
  {
    title: 'It remembers the call',
    text: 'Saath keeps what mattered and gives you one thing to ask next time.',
    icon: <MemoryIcon />,
  },
  {
    title: 'Easy mode for grandparents',
    text: 'Very big text, four family buttons and one big Answer when you call.',
    icon: <PhoneIcon />,
  },
  {
    title: 'Wishes in your voice',
    text: 'Saath writes a wish from your recent calls, ready for you to send.',
    icon: <SparkIcon />,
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
  { name: 'Voice Agents', role: 'hands-free calls with Dost' },
  { name: 'Mayura', role: 'wishes in their language' },
]

/** The questions people ask before they sign up; the rest are on the FAQ page. */
const LANDING_QUESTIONS = ['what', 'need', 'languages', 'why-voice', 'sent-to-sarvam']
const landingFaq = FAQ.flatMap((s) => s.items).filter((it) => LANDING_QUESTIONS.includes(it.id))

/** A soft glow that follows the cursor across the feature cards (CSS does the drawing). */
function spotlight(e: ReactPointerEvent<HTMLElement>) {
  if (e.pointerType !== 'mouse') return
  const card = (e.target as Element).closest<HTMLElement>('.feature')
  if (!card) return
  const r = card.getBoundingClientRect()
  card.style.setProperty('--mx', `${Math.round(e.clientX - r.left)}px`)
  card.style.setProperty('--my', `${Math.round(e.clientY - r.top)}px`)
}

function SectionHead({ id, title, children }: { id: string; title: ReactNode; children?: ReactNode }) {
  return (
    <header className="landing-head" data-reveal>
      <h2 className="landing-title draw-line" id={id}>
        {title}
      </h2>
      {children && <p className="lede">{children}</p>}
    </header>
  )
}

/**
 * Everything under the Welcome hero: how a turn works, the languages, the
 * features and a last nudge back to the form.
 */
export function WelcomeLanding({ onStart, sample }: {
  onStart: () => void
  sample: ComponentProps<typeof TurnDiagram>['sample'] & { said: string; heard: string }
}) {
  return (
    <div className="landing">
      <section className="landing-block landing-how" id="how" aria-labelledby="how-title">
        <SectionHead id="how-title" title="Three steps, every turn">
          You talk. They hear it in their language.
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
            </li>
          ))}
        </ol>
      </section>

      <section className="landing-block landing-langs" aria-labelledby="langs-title">
        <SectionHead id="langs-title" title="Pick any two. Each of you speaks your own." />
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
        <SectionHead id="features-title" title="Made for the people you call most" />
        <ul className="feature-grid" onPointerMove={spotlight}>
          {FEATURES.map((f, i) => (
            <li className="feature" key={f.title} data-reveal style={{ ['--d' as string]: '0s', ['--rv-d' as string]: `${(i % 3) * 70}ms` }}>
              <span className="feature-icon" aria-hidden="true">
                {f.icon}
              </span>
              <h3 className="h2">{f.title}</h3>
              <p className="muted">{f.text}</p>
            </li>
          ))}
        </ul>
      </section>

      <section className="landing-block landing-faq" aria-labelledby="landing-faq-title">
        <SectionHead id="landing-faq-title" title="Questions families ask first" />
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
          <a className="landing-faq-all" href="#faq">
            See all questions <ArrowIcon />
          </a>
        </div>
      </section>

      <section className="landing-block landing-cta" aria-labelledby="cta-title" data-reveal>
        <div className="cta-copy">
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
        </div>
        <div className="cta-talk">
          <p className="cta-line">
            <small>{sample.said}</small>
            <span lang={sample.textLang}>{sample.text}</span>
          </p>
          <p className="cta-line heard">
            <small>{sample.heard}</small>
            <span lang={sample.translatedLang}>{sample.translated}</span>
          </p>
        </div>
      </section>
    </div>
  )
}
