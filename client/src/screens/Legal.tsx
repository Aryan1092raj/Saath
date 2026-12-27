import type { ReactNode } from 'react'
import { BackIcon } from '../components/Icons'

/** When these pages were last checked against the code. Change it when you change them. */
export const LEGAL_UPDATED = '27 December 2026'
const CONTACT = 'the project owner, through the Saath GitHub repository'

function LegalPage({
  eyebrow,
  title,
  intro,
  onClose,
  onOpenOther,
  otherLabel,
  children,
}: {
  eyebrow: string
  title: string
  intro: ReactNode
  onClose: () => void
  onOpenOther: () => void
  otherLabel: string
  children: ReactNode
}) {
  return (
    <article className="legal">
      <header className="legal-head">
        <button type="button" className="btn-link back" onClick={onClose}>
          <BackIcon width={16} height={16} /> Back
        </button>
        <p className="eyebrow">{eyebrow}</p>
        <h1 className="h1">{title}</h1>
        <p className="legal-draft" role="note">
          <strong>Saath is a hackathon project.</strong> This page says how it works today. It has not been checked by a
          lawyer.
        </p>
        <p className="lede">{intro}</p>
        <p className="faint mono">Last updated {LEGAL_UPDATED}</p>
      </header>
      <div className="legal-body card">{children}</div>
      <footer className="legal-foot">
        <button type="button" className="btn btn-ghost btn-sm" onClick={onOpenOther}>
          {otherLabel}
        </button>
      </footer>
    </article>
  )
}

export function Privacy({ onClose, onOpenTerms }: { onClose: () => void; onOpenTerms: () => void }) {
  return (
    <LegalPage
      eyebrow="Saath · Privacy"
      title="Privacy policy"
      intro="What Saath keeps, where your voice and words go and how to take them back."
      onClose={onClose}
      onOpenOther={onOpenTerms}
      otherLabel="Read the terms"
    >
      <section>
        <h2 className="h2">The short version</h2>
        <ul>
          <li>Saath keeps what it needs to run your calls and show your history. It keeps nothing to sell.</li>
          <li>Your speech, text and photos go to Sarvam AI to be written down, translated and spoken.</li>
          <li>If you use Ask Saath, your request goes to Sarvam AI. It goes to Google Gemini or Groq only when Sarvam can’t
            answer and the person running Saath has set those up.</li>
          <li>There are no ads and no tracking cookies. Usage counts are anonymous. You can turn them off.</li>
          <li>You can download your data, delete your cloned voice, or delete your account, in Settings.</li>
        </ul>
      </section>

      <section>
        <h2 className="h2">What you give Saath</h2>
        <ul>
          <li>
            <strong>Your profile:</strong> the name and language you pick. If you use “Continue with Google”, Saath also
            keeps your Google account ID, email address and profile picture link. Saath never asks for a password.
          </li>
          <li>
            <strong>Your voice, if you set it up:</strong> a short recording (about 12 seconds) and your consent. The
            recording goes to Sarvam’s voice cloning once. Saath keeps the voice ID Sarvam returns and the time you
            agreed, not the recording.
          </li>
          <li>
            <strong>Your calls:</strong> what you say is recorded on your device and sent to the Saath server. Saath keeps
            who was in each call, the text of what was said and its translation, plus the translated audio it made in
            your voice or a standard voice. It does not keep your original recordings.
          </li>
          <li>
            <strong>After a call:</strong> a short call memory (summary, mood and questions for next time) and care
            notes (for example, that someone mentioned their health). These are written by AI models and can be wrong.
          </li>
          <li>
            <strong>Everything else you make:</strong> voice notes, voice letters, wishes, photos or PDFs you share in a
            call, memory-book recaps, nicknames and dates you save for family, your contact link, contact requests and who you removed, planned weekly calls and call alerts,
            what Ask Saath and Dost remember for you, a week plan from Cowork, plus choices like easy mode.
          </li>
        </ul>
      </section>

      <section>
        <h2 className="h2">Where it goes</h2>
        <ul>
          <li>
            <strong>Sarvam AI</strong> (a company based in India) receives, through the Saath server: each recording you
            send in a call, note or letter, to turn it into text; that text, to translate it; the words to speak, to
            make audio; your voice sample, once; a call’s words when it ends, to write the call memory and care notes;
            photos you share, to read them; what you ask for in a wish; and, in a call with Dost (our AI), the last few
            messages, to write its answer and check whether you may be in danger. In a hands-free call with Dost, your browser sends
            your voice straight to Sarvam until you end the call, along with a number that stands for your account, your
            first name, up to six family names, one question left from your last family call and the notes, plan and family week described below. When that call ends, Saath sends your words to Sarvam once more to pick out up to three facts to remember. Sarvam handles all this under its own terms and privacy policy.
          </li>
          <li>
            <strong>Google</strong>, only if the person running Saath has Google sign-in switched on and you use it:
            Google confirms who you are and sends Saath your account ID, email and picture. The page also loads its
            fonts from Google Fonts, which means Google sees your IP address when the page loads.
          </li>
          <li>
            <strong>Ask Saath</strong>, only when you use it: Sarvam AI receives what you asked, the last few messages
            with the assistant, the draft you are working on in it, your name and language and those of your family
            on Saath, plus your family week: how long since each call, planned calls, coming birthdays and festivals,
            what you asked Saath or Dost to remember, and your week plan. You can read and delete those notes in Settings. If you speak, Sarvam writes it down first. <strong>Google Gemini or Groq</strong> receive the same
            request, but not your recording, only when Sarvam can’t answer and the person running Saath has set those
            up. Ask Saath doesn’t send any of them your calls or the letters and notes you have sent or received.
          </li>
          <li>
            <strong>Sarvam Cowork</strong>, only if you connect it in Settings: your Cowork agent can read your name,
            your family’s names and languages, how long since each call, planned calls, birthdays and festivals coming up,
            how many voice notes and care notes are waiting, and what you asked Ask Saath to remember. It can save one
            week plan in Saath and change nothing else. It never gets what was said in calls, notes or letters, or what
            Dost remembers. Disconnect it in Settings and the link stops working at once.
          </li>
          <li>
            <strong>Video</strong>, only when someone turns a camera on: the picture goes straight between your devices,
            or through a relay when they can’t connect directly. Saath doesn’t record it. The people in the call and
            the Google service that helps devices find each other can see your IP address.
          </li>
          <li>
            <strong>The people in your calls</strong> see what you say there and the call memory. Family you send notes,
            letters or wishes to see those.
          </li>
          <li>
            <strong>The host:</strong> Saath runs on a server chosen by whoever deploys it. Like most web servers, it can
            write standard access logs (such as IP address, time and the address requested).
          </li>
        </ul>
        <p>Saath does not sell your data, does not show ads and does not share your data with advertisers.</p>
      </section>

      <section>
        <h2 className="h2">On your device</h2>
        <p>
          Saath uses your browser’s storage (local and session storage), not cookies, for: your sign-in (your profile
          and a private sign-in key), your choices (theme, captions, live mode, easy mode, 3D effects), which tips and
          notices you have seen, the last call you were in (so a reload can find its recap) and whether you turned
          usage counts off. These are needed for the app to work and stay on this device. The server keeps only a
          scrambled copy (a hash) of each sign-in key, with when it was made and last used and your browser’s
          user-agent text (which names the browser and system), so you can see your devices in Settings.
        </p>
      </section>

      <section>
        <h2 className="h2">Usage counts</h2>
        <p>
          To see which parts of Saath get used, the app sends the Saath server the name of a screen when you open it
          (like “home”) and a few moments (a call ended, a letter was sent). The server adds one to that day’s count.
          Nothing about you goes with it: no account, sign-in key, IP address or device details are stored with the
          counts. Nothing is sent if your browser asks sites not to track you (Do Not Track or Global Privacy Control),
          or if you turn it off in the storage notice or in Settings.
        </p>
      </section>

      <section>
        <h2 className="h2">How long it stays</h2>
        <p>Backup copies are replaced over time, so deleted data can stay in one for up to 14 days or 14 deploys.</p>
        <ul>
          <li>Your data stays until you delete it, or until the person running Saath clears the server.</li>
          <li>A sign-in lasts 90 days unless you sign out sooner. Audio and photo links stop working after a few hours.</li>
          <li>Some test deployments reset all data whenever the server restarts.</li>
        </ul>
      </section>

      <section>
        <h2 className="h2">Your choices</h2>
        <ul>
          <li>
            <strong>Download my data</strong> (Settings) saves everything you made and everything sent to you as a file.
          </li>
          <li>
            <strong>Delete my cloned voice</strong> (Settings) removes the voice from Saath and asks Sarvam to delete it.
          </li>
          <li>
            <strong>Delete my account</strong> (Settings, type DELETE) removes your name, email, Google link, voice
            consent and cloned voice (Saath asks Sarvam to delete it too), the notes, letters, wishes and photos you sent
            with their audio, your recaps, the nicknames and dates you saved, care notes about you, the audio of what you
            said in calls, plus every sign-in. Calls you shared stay in the other person’s history as text, with your
            name shown as “Deleted user”, so their history still makes sense. The words of calls you had only with Dost
            (our AI) are erased.
          </li>
          <li>
            <strong>Sign out</strong> one device or every device, in Settings. “Start over” on Home only signs this
            device out; it deletes nothing.
          </li>
        </ul>
      </section>

      <section>
        <h2 className="h2">Other people’s voices</h2>
        <p>
          Only record your own voice for cloning. Your cloned voice speaks only what you said, typed or approved in
          Saath. Wishes are written by Saath. Care
          notes and memories describe what the people in a call said, so only call people who know that Saath translates
          and remembers the call.
        </p>
      </section>

      <section>
        <h2 className="h2">Questions or changes</h2>
        <p>
          Ask {CONTACT}. If this policy changes, the date at the top changes too.
        </p>
      </section>
    </LegalPage>
  )
}

export function Terms({ onClose, onOpenPrivacy }: { onClose: () => void; onOpenPrivacy: () => void }) {
  return (
    <LegalPage
      eyebrow="Saath · Terms"
      title="Terms of use"
      intro="The plain rules for using Saath."
      onClose={onClose}
      onOpenOther={onOpenPrivacy}
      otherLabel="Read the privacy policy"
    >
      <section>
        <h2 className="h2">What Saath is</h2>
        <p>
          Saath translates calls, notes and letters between family members, in each person’s own voice. It was built for
          the Sarvam AI Year-End Hackathon 2026. It is free to use and offered as it is. It may change, pause or stop at
          any time.
        </p>
      </section>

      <section>
        <h2 className="h2">Translations and AI can be wrong</h2>
        <ul>
          <li>
            Speech recognition, translation, voices, call memories, wishes and care notes are made by AI models. They can
            mishear, mistranslate or miss things. Check anything important with the person directly.
          </li>
          <li>Care notes are reminders, not medical advice. Saath is not for emergencies: call your local emergency number.</li>
        </ul>
      </section>

      <section>
        <h2 className="h2">Using it fairly</h2>
        <ul>
          <li>Only clone your own voice and only after you agree to it in the app.</li>
          <li>Don’t use Saath to pretend to be someone else, to deceive, harass or threaten anyone, or to break the law.</li>
          <li>Only share photos and documents you are allowed to share. Only call people who know Saath is translating.</li>
          <li>Don’t try to break, overload or get around the limits of the service, or reach other people’s calls.</li>
          <li>Keep your devices and call codes to yourself. Anyone with your sign-in on a device can use your account.</li>
        </ul>
        <p>Accounts that break these rules may be removed.</p>
      </section>

      <section>
        <h2 className="h2">Your content</h2>
        <p>
          What you say and make stays yours. You let Saath store it, process it and send it to Sarvam AI as needed to
          run the features you use, as the privacy policy explains. You can download or delete it in Settings.
        </p>
      </section>

      <section>
        <h2 className="h2">Other services</h2>
        <p>
          Saath relies on Sarvam AI for speech, translation and voices. It optionally relies on Google for sign-in. Those
          services have their own terms. If they are slow or down, parts of Saath may not work.
        </p>
      </section>

      <section>
        <h2 className="h2">No promises</h2>
        <p>
          Saath is a hackathon project. As far as the law allows, it comes with no guarantee that it will be available,
          accurate or keep your data forever. As far as the law allows, its makers are not responsible for losses from using it. Keep your own
          copy of anything that matters (Settings, Download my data).
        </p>
      </section>

      <section>
        <h2 className="h2">Changes and questions</h2>
        <p>
          These terms may change as Saath does; the date at the top shows the latest version. Ask {CONTACT}.
        </p>
      </section>
    </LegalPage>
  )
}
