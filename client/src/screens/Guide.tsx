import { useCallback, useEffect, useId, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import { ArrowIcon, BackIcon, CheckIcon } from '../components/Icons'
import { RibbonBand } from '../components/LanguageBridge'
import { GuideArt } from '../components/GuideArt'
import { canUse3D } from '../three/support'
import { useTilt } from '../hooks/useTilt'
import '../pages.css'

/* ---------- illustrations: flat Ember shapes over a fading halftone field ---------- */

function Halftone({ cx = 120, cy = 90, r = 88 }: { cx?: number; cy?: number; r?: number }) {
  const id = 'ht' + useId().replace(/[^a-zA-Z0-9_-]/g, '')
  return (
    <>
      <defs>
        <pattern id={`${id}-dots`} width="7" height="7" patternUnits="userSpaceOnUse">
          <circle cx="3.5" cy="3.5" r="1.25" className="gi-dot" />
        </pattern>
        <radialGradient id={`${id}-fade`}>
          <stop offset="0" stopColor="#fff" stopOpacity="0.9" />
          <stop offset="1" stopColor="#fff" stopOpacity="0" />
        </radialGradient>
        <mask id={`${id}-mask`}>
          <circle cx={cx} cy={cy} r={r} fill={`url(#${id}-fade)`} />
        </mask>
      </defs>
      <rect width="240" height="180" fill={`url(#${id}-dots)`} mask={`url(#${id}-mask)`} />
    </>
  )
}

function Sparkle({ x, y, s = 1, them = false }: { x: number; y: number; s?: number; them?: boolean }) {
  return (
    <path
      className={them ? 'gi-them' : 'gi-you'}
      transform={`translate(${x} ${y}) scale(${s})`}
      d="M0-7C.5-2.5 2.5-.5 7 0 2.5.5.5 2.5 0 7-.5 2.5-2.5.5-7 0-2.5-.5-.5-2.5 0-7Z"
    />
  )
}

function ArtLanguages() {
  return (
    <svg width="240" height="180" viewBox="0 0 240 180" className="guide-art" aria-hidden="true">
      <Halftone />
      <rect x="14" y="34" width="104" height="44" rx="14" className="gi-you-soft" />
      <path d="M34 78 l-6 12 16-12z" className="gi-you-soft" />
      <text x="66" y="62" textAnchor="middle" className="gi-text gi-you-ink" lang="hi">
        कैसे हो?
      </text>
      <path d="M118 66 C 150 60, 150 104, 130 112" className="gi-trail" />
      <path d="M126 104 l4 8 8-3" className="gi-trail-head" />
      <rect x="96" y="104" width="130" height="44" rx="14" className="gi-them-soft" />
      <path d="M206 148 l6 12 -16-12z" className="gi-them-soft" />
      <text x="161" y="132" textAnchor="middle" className="gi-text gi-them-ink" lang="en">
        How are you?
      </text>
      <Sparkle x={196} y={36} s={1.2} them />
      <Sparkle x={30} y={140} s={0.8} />
    </svg>
  )
}

function ArtVoice() {
  const bars = [10, 22, 34, 18, 28, 12]
  return (
    <svg width="240" height="180" viewBox="0 0 240 180" className="guide-art" aria-hidden="true">
      <Halftone />
      {bars.map((h, i) => (
        <rect key={`l${i}`} x={22 + i * 11} y={90 - h / 2} width="5" height={h} rx="2.5" className="gi-you" opacity={0.35 + i * 0.1} />
      ))}
      {bars.map((_, i) => (
        <rect key={`r${i}`} x={157 + i * 11} y={90 - bars[5 - i] / 2} width="5" height={bars[5 - i]} rx="2.5" className="gi-them" opacity={0.95 - i * 0.1} />
      ))}
      <rect x="102" y="44" width="36" height="62" rx="18" className="gi-you" />
      <path d="M90 92a30 30 0 0 0 60 0M120 122v16M104 140h32" className="gi-stroke" />
      <g transform="translate(150 34)">
        <path d="M14 0 28 6v10c0 9-6 15-14 18C6 31 0 25 0 16V6Z" className="gi-them-soft gi-edge" />
        <path d="m8 16 4 4 8-9" className="gi-check" />
      </g>
      <text x="120" y="166" textAnchor="middle" className="gi-mono">
        ~12 s
      </text>
    </svg>
  )
}

function ArtCode() {
  const code = 'K7PM4Q'
  return (
    <svg width="240" height="180" viewBox="0 0 240 180" className="guide-art" aria-hidden="true">
      <Halftone cx={100} />
      <rect x="40" y="18" width="104" height="148" rx="16" className="gi-surface gi-edge" />
      <rect x="76" y="26" width="32" height="5" rx="2.5" className="gi-line" />
      <text x="92" y="58" textAnchor="middle" className="gi-mono gi-small">
        YOUR CALL CODE
      </text>
      {code.split('').map((ch, i) => (
        <g key={i} transform={`translate(${50 + i * 14.5} 68)`}>
          <rect width="12" height="20" rx="3" className="gi-you-soft" />
          <text x="6" y="14.5" textAnchor="middle" className="gi-mono gi-code">
            {ch}
          </text>
        </g>
      ))}
      <rect x="54" y="104" width="76" height="22" rx="11" className="gi-you" />
      <text x="92" y="119" textAnchor="middle" className="gi-mono gi-on-you">
        Share link
      </text>
      <path d="M150 112 C 172 100, 182 90, 192 70" className="gi-trail" />
      <circle cx="198" cy="58" r="18" className="gi-them-soft gi-edge" />
      <path d="M191 58h14M199 52l6 6-6 6" className="gi-arrow" />
      <Sparkle x={210} y={128} s={0.9} them />
    </svg>
  )
}

function ArtHold() {
  const r = 46
  const c = 2 * Math.PI * r
  return (
    <svg width="240" height="180" viewBox="0 0 240 180" className="guide-art" aria-hidden="true">
      <Halftone />
      <circle cx="120" cy="86" r={r} className="gi-ring-track" />
      <circle
        cx="120"
        cy="86"
        r={r}
        className="gi-ring"
        strokeDasharray={`${c * 0.4} ${c}`}
        transform="rotate(-90 120 86)"
      />
      <circle cx="120" cy="86" r="34" className="gi-you" />
      <rect x="113" y="70" width="14" height="22" rx="7" className="gi-on-you-fill" />
      <path d="M108 88a12 12 0 0 0 24 0M120 100v5" className="gi-on-you-stroke" />
      <text x="120" y="160" textAnchor="middle" className="gi-mono">
        0:12 / 0:30
      </text>
      <Sparkle x={186} y={44} s={1.1} them />
      <Sparkle x={52} y={128} s={0.7} />
    </svg>
  )
}

function ArtMemory() {
  return (
    <svg width="240" height="180" viewBox="0 0 240 180" className="guide-art" aria-hidden="true">
      <Halftone />
      <rect x="44" y="24" width="152" height="132" rx="14" className="gi-surface gi-edge" />
      <text x="58" y="46" className="gi-mono gi-small">
        CALL MEMORY
      </text>
      <rect x="58" y="56" width="110" height="6" rx="3" className="gi-line" />
      <rect x="58" y="68" width="124" height="6" rx="3" className="gi-line" />
      <rect x="58" y="80" width="84" height="6" rx="3" className="gi-line" />
      {[0, 1, 2].map((i) => (
        <g key={i} transform={`translate(58 ${100 + i * 17})`}>
          <circle cx="5" cy="5" r="5" className="gi-them" />
          <rect x="16" y="2" width={[96, 78, 104][i]} height="6" rx="3" className="gi-them-soft" />
        </g>
      ))}
      <Sparkle x={196} y={26} s={1.4} />
      <Sparkle x={36} y={150} s={0.8} them />
    </svg>
  )
}

/* ---------- steps ---------- */

type Step = { short: string; title: ReactNode; body: ReactNode; tips?: string[] } & (
  | { art: () => ReactNode; lines: [ReactNode, ReactNode]; video?: undefined }
  | { video: { src: string; poster: string; label: string } }
)

const STEPS: Step[] = [
  {
    short: 'Languages',
    title: (
      <>
        Speak <em>your</em> language. They hear <em className="them">theirs</em>.
      </>
    ),
    body: "Talk the way you always do, Hinglish and all. Saath turns your words into their language and their replies into yours.",
    tips: ['11 languages: Hindi, Bengali, Tamil, Telugu, Kannada, Malayalam, Marathi, Gujarati, Punjabi, Odia and English'],
    art: ArtLanguages,
    lines: [<span lang="hi">नानी, आप कैसी हैं?</span>, 'Nani hears it in Tamil and answers in Tamil'],
  },
  {
    short: 'Your voice',
    title: (
      <>
        Your words, in <em>your</em> voice.
      </>
    ),
    body: 'Read a few lines for about 12 seconds. Saath can then speak your translated words in a voice that sounds like you. Only record your own voice and only if you agree to it.',
    tips: [
      'Rather not? Skip it and a clear standard voice speaks for you.',
      'Record or re-record any time from Home.',
    ],
    art: ArtVoice,
    lines: ['You read a few lines aloud', 'Saath learns how you sound'],
  },
  {
    short: 'Start a call',
    title: (
      <>
        Start a call. <em>Share the code.</em>
      </>
    ),
    body: 'Tap Start a call to get a 6-character code. Send them the link, or read the code out over the phone. They join from their own phone or laptop.',
    tips: ['Someone sent you a code? Type it under "Got a code?" on Home.'],
    art: ArtCode,
    lines: ['You send K7PM4Q to Nani', 'Nani joins from her phone'],
  },
  {
    short: 'Tap to talk',
    title: (
      <>
        Tap to talk. <em>Tap again to send.</em>
      </>
    ),
    body: 'Tap the big button, speak, then tap again to send. Or hold the button while you speak and let go to send. On a computer, Space works the same way. They hear it in their language a few seconds later. Each turn can be up to 30 seconds.',
    tips: [
      'Tap "Join with audio" first so your phone can play sound.',
      'A quiet room and the phone close to your mouth work best.',
      'Take turns, like a walkie-talkie.',
    ],
    art: ArtHold,
    lines: ['Tap the button and speak', 'Tap again. Nani hears it in her language'],
  },
  {
    short: 'After the call',
    title: (
      <>
        After the call, <em className="them">a little memory</em>.
      </>
    ),
    body: "When you end a call, Saath writes a short memory of what you talked about, plus a few things to ask next time. Find them in Past calls under Memories, and on each person's page under Family.",
    art: ArtMemory,
    lines: ['Your call ends', 'Next time, ask: “How is your knee?”'],
  },
  {
    short: 'Watch a demo',
    title: (
      <>
        See <em>a whole call</em>.
      </>
    ),
    body: 'Asha speaks English and her grandmother speaks Tamil. Watch them start a call, talk and see what Saath keeps for next time. Then Asha talks to Dost, our AI. It takes about two and a half minutes and has subtitles.',
    video: { src: '/demo.mp4', poster: '/demo-poster.jpg', label: 'Demo of a translated call in Saath, with subtitles' },
  },
]

export const GUIDE_STEP_COUNT = STEPS.length

const SWIPE_PX = 48

function typingInField(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  // The arrow keys seek inside a focused video.
  return target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT', 'VIDEO'].includes(target.tagName)
}

/**
 * The "how Saath works" walkthrough. Shown once after onboarding (firstTime) and
 * any time from the top bar. Arrow keys and swipes move between steps; Esc leaves.
 */
export function Guide({
  firstTime,
  onDone,
}: {
  firstTime: boolean
  /** Called when the person finishes the last step or skips/closes the guide. */
  onDone: (how: 'finished' | 'skipped') => void
}) {
  const [step, setStep] = useState(0)
  const [dir, setDir] = useState<1 | -1>(1)
  const headingRef = useRef<HTMLHeadingElement>(null)
  const rootRef = useRef<HTMLElement>(null)
  const swipe = useRef<{ x: number; y: number; id: number } | null>(null)
  const titleId = useId()
  const tilt = useTilt<HTMLDivElement>(4)
  // The step pictures take the guide's one canvas; the ribbon band then draws in SVG.
  const [scenes3D] = useState(() => canUse3D())
  const last = step === STEPS.length - 1

  const go = useCallback((to: number) => {
    setStep((cur) => {
      const next = Math.max(0, Math.min(STEPS.length - 1, to))
      if (next !== cur) setDir(next > cur ? 1 : -1)
      return next
    })
  }, [])

  const next = useCallback(() => {
    if (last) onDone('finished')
    else go(step + 1)
  }, [last, step, go, onDone])

  const back = useCallback(() => go(step - 1), [step, go])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.altKey || e.ctrlKey || e.metaKey || typingInField(e.target)) return
      // App keeps the onboarding guide mounted but hidden while a page is open over it.
      if (rootRef.current?.closest('[hidden]')) return
      if (e.key === 'ArrowRight') {
        e.preventDefault()
        if (!last) go(step + 1)
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault()
        go(step - 1)
      } else if (e.key === 'Escape') {
        e.preventDefault()
        onDone('skipped')
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [step, last, go, onDone])

  // Move focus to the step's heading so screen readers read the new step.
  useEffect(() => {
    headingRef.current?.focus({ preventScroll: true })
  }, [step])

  const onPointerDown = (e: ReactPointerEvent) => {
    if (e.pointerType === 'mouse') return
    swipe.current = { x: e.clientX, y: e.clientY, id: e.pointerId }
  }
  const onPointerUp = (e: ReactPointerEvent) => {
    const s = swipe.current
    swipe.current = null
    if (!s || s.id !== e.pointerId) return
    const dx = e.clientX - s.x
    const dy = e.clientY - s.y
    if (Math.abs(dx) < SWIPE_PX || Math.abs(dx) < Math.abs(dy) * 1.5) return
    if (dx < 0 && !last) go(step + 1)
    else if (dx > 0) go(step - 1)
  }

  const s = STEPS[step]

  return (
    <section className="guide" ref={rootRef} aria-labelledby={titleId} aria-roledescription="walkthrough">
      <div className="guide-card card rise" data-tilt-card="2">
        <RibbonBand progress={(step + 1) / STEPS.length} flat={scenes3D} />
        <header className="guide-top">
          <p className="eyebrow">How Saath works</p>
          <span className="guide-count mono" aria-hidden="true">
            <b>{String(step + 1).padStart(2, '0')}</b> / {String(STEPS.length).padStart(2, '0')}
          </span>
          <span className="spacer" />
          <button type="button" className="btn-link guide-skip" onClick={() => onDone('skipped')}>
            {firstTime ? 'Skip guide' : 'Close'}
          </button>
        </header>

        <div
          className="guide-stage"
          onPointerDown={onPointerDown}
          onPointerUp={onPointerUp}
          onPointerCancel={() => (swipe.current = null)}
        >
          <div className="guide-step">
            {s.video ? (
              <video
                className="guide-video"
                src={s.video.src}
                poster={s.video.poster}
                aria-label={s.video.label}
                controls
                playsInline
                preload="none"
                // Dragging the video's timeline is not a swipe to another step.
                onPointerDown={(e) => e.stopPropagation()}
              />
            ) : (
              <div className="guide-art-wrap tilt" ref={tilt}>
                <div className="tilt-layer">
                  <GuideArt step={step}>
                    <div className={`guide-art-in ${dir > 0 ? 'from-right' : 'from-left'}`} key={step}>
                      {s.art()}
                    </div>
                  </GuideArt>
                </div>
                <div className="guide-lines" key={step} aria-hidden="true">
                  {s.lines.map((line, i) => (
                    <div className="guide-line" key={i}>
                      {line}
                    </div>
                  ))}
                </div>
              </div>
            )}
            <div className={`guide-copy guide-in ${dir > 0 ? 'from-right' : 'from-left'}`} key={step}>
              <p className="sr-only" aria-live="polite">
                Step {step + 1} of {STEPS.length}
              </p>
              <h1 className="guide-title" id={titleId} ref={headingRef} tabIndex={-1}>
                {s.title}
              </h1>
              <p className="guide-body">{s.body}</p>
              {s.tips && (
                <ul className="guide-tips">
                  {s.tips.map((t) => (
                    <li key={t}>{t}</li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </div>

        <footer className="guide-nav">
          <div className="guide-dots" role="group" aria-label="Guide steps">
            {STEPS.map((st, i) => (
              <button
                key={st.short}
                type="button"
                className="guide-dot"
                aria-label={`Step ${i + 1}: ${st.short}`}
                aria-current={i === step ? 'step' : undefined}
                onClick={() => go(i)}
              >
                <span>{st.short}</span>
              </button>
            ))}
          </div>
          <span className="spacer" />
          <button type="button" className="btn btn-ghost btn-sm" onClick={back} disabled={step === 0}>
            <BackIcon /> Back
          </button>
          <button type="button" className="btn btn-primary btn-sm" onClick={next}>
            {last ? (
              <>
                {firstTime ? 'Start calling' : 'Done'} <CheckIcon />
              </>
            ) : (
              <>
                Next <ArrowIcon />
              </>
            )}
          </button>
        </footer>
      </div>
    </section>
  )
}
