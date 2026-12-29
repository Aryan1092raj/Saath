/**
 * FAQ content. Each answer is a list of blocks: a string is a paragraph, a string
 * array is a bulleted list. Keep answers true to how the app works today.
 */
export type FaqBlock = string | string[]
export type FaqItem = { id: string; q: string; a: FaqBlock[] }
export type FaqSection = { id: string; title: string; items: FaqItem[] }

export const FAQ: FaqSection[] = [
  {
    id: 'start',
    title: 'Getting started',
    items: [
      {
        id: 'what',
        q: 'What is Saath?',
        a: [
          'Saath helps people talk when they speak different languages. You speak yours, they hear theirs, in a voice that sounds like you. Their reply comes back to you the same way.',
          'It was made for calls with family: a grandparent in Tamil Nadu, a cousin abroad, anyone you wish you could talk to more easily.',
        ],
      },
      {
        id: 'need',
        q: 'What do I need?',
        a: [
          'A phone or laptop with a microphone and an up-to-date browser. There is nothing to install.',
          'The other person needs the same. They set up their own name and language the first time they open Saath.',
        ],
      },
      {
        id: 'account',
        q: 'Do I need a password?',
        a: [
          'No. Saath never asks for a password. You give your name and the language you speak. Saath keeps you signed in on this device with a private sign-in key. Where the server has it switched on, you can also sign in with Google instead.',
          'Each device gets its own key. In Settings you can see where you are signed in, sign out one device, or sign out everywhere.',
        ],
      },
      {
        id: 'first-call',
        q: 'How do I call someone?',
        a: [
          [
            'On Home, tap Start a call. You get a 6-character code.',
            'Send them the link with Copy link or Share, or read the code out over the phone.',
            'They open the link (or type the code under "Got a code?") and join. If it is their first time, they add their name and language first, then go straight into your call.',
          ],
        ],
      },
      {
        id: 'alone',
        q: 'Can I try Saath alone?',
        a: [
          'Yes. Start a call and tap Talk to Dost, our AI. Pick the language Dost speaks, then talk in yours: Dost listens and answers, translated both ways like any call.',
          'Dost is an AI, not a person, a doctor or a counsellor. It stops after about 30 replies. In an emergency in India, call 112.',
        ],
      },
      {
        id: 'how-many',
        q: 'Can more than two people join a call?',
        a: ['Yes, up to eight. Send everyone the same code or link. Each person hears the others in their own language.'],
      },
    ],
  },
  {
    id: 'calls',
    title: 'Calls & languages',
    items: [
      {
        id: 'languages',
        q: 'Which languages does Saath speak?',
        a: [
          'Eleven: Hindi, Bengali, Tamil, Telugu, Kannada, Malayalam, Marathi, Gujarati, Punjabi, Odia and English. Each person picks one when they start.',
        ],
      },
      {
        id: 'how-translation',
        q: 'How does the translation work?',
        a: [
          'When you finish a turn (tap again, or let go if you were holding the button), your recording goes to the Saath server, which runs it through three Sarvam steps:',
          [
            'Saaras v4 turns your speech into text.',
            "Sarvam-Translate, or DeepSeek V4.1 Flash on Sarvam once you have been talking, puts that text into the other person's language.",
            'Your cloned voice (Instant Voice Cloning) or a standard Bulbul v4 voice speaks it aloud.',
          ],
          'The other person hears the result. Under each message you can see how long each step took.',
        ],
      },
      {
        id: 'hinglish',
        q: 'Can I mix Hindi and English, or switch languages?',
        a: [
          'Yes. Speech is read in a mode built for mixed speech, so "Kal office mein meeting hai" works fine. Saath also notices which language you actually spoke and translates from that.',
          "If you and the other person picked the same language, your words aren't translated, just spoken.",
        ],
      },
      {
        id: 'turns',
        q: 'Is it a live call, like a phone call?',
        a: [
          'By default it works like a walkie-talkie. Tap to talk, tap again to send. Or hold the button while you speak and let go to send. A few seconds later they hear it in their language. Replies play one at a time, so nobody talks over anyone.',
          'Once someone has joined, you can turn on Live in the call room. Then you just talk: Saath notices when you finish a sentence and sends it on its own. Headphones help, so it does not pick up their voice from your speaker.',
          "Wait until the other person has joined before you start. Saath needs someone to translate for.",
        ],
      },
      {
        id: 'see-text',
        q: 'Can I read what was said?',
        a: [
          'Yes. Each message shows the original words in small text and the translation in large text, so you can check both.',
        ],
      },
      {
        id: 'limit',
        q: 'How long can I talk in one go?',
        a: [
          'Up to 30 seconds per turn. Recording stops on its own just before that. For longer stories, pause and send it in parts. Very short taps (under half a second) are ignored.',
        ],
      },
    ],
  },
  {
    id: 'voice',
    title: 'Voice cloning & consent',
    items: [
      {
        id: 'why-voice',
        q: 'Why does Saath want a recording of my voice?',
        a: [
          'So your translated words sound like you, not a stranger. You read a few lines for about 12 seconds. It is optional.',
        ],
      },
      {
        id: 'voice-stored',
        q: 'What happens to my voice sample?',
        a: [
          "The sample goes through the Saath server to Sarvam's Instant Voice Cloning, which creates a voice for you. Saath keeps that voice's ID and the time you agreed, not the recording itself.",
          'Your cloned voice speaks only what you said, typed or approved. Wishes are written by Saath.',
        ],
      },
      {
        id: 'others-voice',
        q: "Can I record someone else's voice for them?",
        a: [
          'No. Only record your own voice and only if you agree to it being cloned. That is what the consent box asks you to confirm.',
          'If a parent or grandparent wants their own voice, they can set it up on their own phone when they join.',
        ],
      },
      {
        id: 'rerecord',
        q: 'How do I re-record, or set up my voice later?',
        a: [
          'On Home, find the voice panel next to "Your voice is ready" or "Using a standard voice". Then tap Re-record or Set up. Settings has the same button.',
          'To go back to the standard voice, open Settings and tap "Delete my cloned voice". Saath forgets the voice and asks Sarvam to delete it too.',
        ],
      },
      {
        id: 'standard-voice',
        q: 'Why did a message play in a standard voice?',
        a: [
          "Saath uses a standard Bulbul voice when you haven't set up your own, when a message is very long, or when your cloned voice can't speak that language. The label on each message shows which voice was used.",
        ],
      },
    ],
  },
  {
    id: 'more',
    title: 'Notes, letters & more',
    items: [
      {
        id: 'contacts',
        q: 'How do I save someone as a contact?',
        a: [
          'Open Family, then Contacts, and tap Add contact. Send them your Saath link, or paste theirs. The person who owns the link gets a request, and you can call each other once they accept. Your link keeps working until you tap Get a new link.',
          'Save to phone adds them to your phone contacts with a link that opens them in Saath. Remove stops both of you calling and writing to each other.',
        ],
      },
      {
        id: 'notes',
        q: 'Can I leave a message when they are busy?',
        a: [
          'Yes. On Home, tap Note on someone in your family. Tap the button to record and tap again to stop, or hold it while you speak. A note can be up to 30 seconds. They hear it in their language, in your voice if you set it up. They can reply with a note of their own. Notes go to people you have already called.',
        ],
      },
      {
        id: 'letters',
        q: 'What is a voice letter?',
        a: [
          'For things that need more than a call. Open Letters, pick someone and speak for up to five minutes. Saath writes it up neatly and translates it. They can read it or tap "Read it to me".',
        ],
      },
      {
        id: 'photos',
        q: 'Can I share a photo during a call?',
        a: [
          'Yes: a recipe, a letter, a notice. In the call room, tap More, then Share photo. Pick a photo or a one-page PDF. Saath reads the text in it and shows it to each person in their language, with a button to hear it.',
        ],
      },
      {
        id: 'wishes',
        q: 'How do wishes work?',
        a: [
          'Open Wishes, pick someone and an occasion, like a birthday or Pongal. Saath writes a short wish from your recent calls, puts it in their language and reads it out, in your voice if you set it up. You can change the tone, edit it or write it again before you send it. It arrives in their voice notes.',
          'Add birthdays and anniversaries under Birthdays. Home then shows what is coming up.',
        ],
      },
      {
        id: 'care',
        q: 'What are care notes?',
        a: [
          'After a call, Saath checks whether anyone mentioned their health, sounded low, made a promise, or said something worrying. It lists what it finds under Care so you remember to follow up. They are gentle reminders made by a model. They can be wrong. They are not medical advice.',
        ],
      },
      {
        id: 'memory-book',
        q: 'What is the memory book?',
        a: [
          "Everything you've shared, month by month: calls, notes, letters, photos and wishes. Ask for a month's recap and Saath reads it to you in your language.",
        ],
      },
    ],
  },
  {
    id: 'privacy',
    title: 'Privacy',
    items: [
      {
        id: 'sent-to-sarvam',
        q: 'What is sent to Sarvam?',
        a: [
          'To make a call work, the Saath server sends Sarvam:',
          [
            'each recording you send in a call, to turn it into text',
            'that text, to translate it',
            'the translation, to speak it aloud',
            'your voice sample, once, if you set up your voice',
            "the call's words when it ends, so Sarvam 105B can write the call memory and Sarvam Prism can look for anything to follow up",
            'voice notes and voice letters you record, to write them down and translate them',
            'photos you share in a call, to write down the text in them and translate it',
            'what you ask for in a wish: who it is for, the occasion, your note and a few recent call memories',
          ],
          "In a hands-free call with Dost, your browser sends your voice straight to Sarvam until you end the call. Everything else goes through the Saath server. The server's Sarvam keys stay on the server.",
        ],
      },
      {
        id: 'kept',
        q: 'What does Saath keep?',
        a: [
          "On the Saath server's database:",
          [
            'your name, language, voice ID and when you agreed to cloning',
            'call codes and who was in each call',
            'what was said in each turn and its translation',
            'the translated audio clips',
            'the call memory: summary, mood and questions for next time',
            'voice notes, voice letters, wishes and shared photos, with their translations and audio',
            'care notes from each call, family dates you add and nicknames you give people',
          ],
          'On your device: your Saath profile, its sign-in key and your choices (theme, captions, live mode). Saath stores no passwords. The server keeps only a scrambled copy (a hash) of each sign-in key.',
          'Settings > Download my data gives you all of it as a file.',
        ],
      },
      {
        id: 'tracking',
        q: 'Does Saath track me?',
        a: [
          'No ads and no tracking cookies. Nothing is sold. To see which parts get used, the app tells the Saath server the name of a screen when you open it (like "home") and a few moments, like a call ending. The server only adds one to that day\'s count: no name, account, IP address or device goes with it.',
          'It sends nothing if your browser asks sites not to track (Do Not Track or Global Privacy Control). You can also turn it off in Settings > Your data, or in the note about storage the first time you open Saath. The privacy policy (link at the bottom of every page) has the details.',
        ],
      },
      {
        id: 'who-sees',
        q: 'Who can see my calls?',
        a: [
          'Only the people in a call see its messages. Each of them sees the call memory on Home afterwards. Once a call is full, nobody else can join. Share the code only with the people you are calling.',
          'Every request needs your sign-in key and the server checks it is yours: nobody can open your calls, notes, letters, wishes, care notes or memory book by guessing a number. Audio and photo links stop working after a few hours.',
        ],
      },
      {
        id: 'delete',
        q: 'Can I delete my data?',
        a: [
          'Yes. Open Settings, scroll to "Delete my account" and type DELETE. This removes, for good:',
          [
            'your name, email, Google link and voice consent',
            'your cloned voice, in Saath and at Sarvam',
            'voice notes, letters and wishes you sent (drafts too), with their audio',
            'photos you shared in calls, your call recaps and memory-book recaps',
            'nicknames and birthdays you saved for family, plus care notes about you',
            'the audio of everything you said in calls',
            'every sign-in, on every device',
          ],
          'Some things stay so the other person’s history still makes sense. Calls you shared stay in their list with you shown as "Deleted user". Your words stay there as text. Notes, letters and wishes they sent you stay in their sent list. Their own nicknames and dates for you stay theirs.',
          'Want a copy first? Settings > Download my data saves everything as a file. "Start over" on Home only signs this device out; it deletes nothing.',
        ],
      },
    ],
  },
  {
    id: 'help',
    title: 'Troubleshooting',
    items: [
      {
        id: 'mic',
        q: "My microphone doesn't work",
        a: [
          [
            'Allow the microphone when your browser asks. If you said no earlier, open the site settings (the icon left of the address) and allow it, then reload.',
            'Make sure no other app, like a video call, is using the mic.',
            'The microphone only works on a secure (https) link.',
          ],
          'Even with the mic off, you can still join and listen.',
        ],
      },
      {
        id: 'iphone',
        q: "I can't hear anything (especially on iPhone)",
        a: [
          'Tap "Join with audio" when the call opens. Phones block sound until you tap once. Then check that the volume is up.',
          'Sound plays only for the listener: you hear their messages, not your own.',
        ],
      },
      {
        id: 'too-long',
        q: 'It says my message was longer than 30 seconds',
        a: ['Each turn can be up to 30 seconds. Say it in two shorter parts.'],
      },
      {
        id: 'nothing-heard',
        q: 'It says it couldn\'t hear anything',
        a: [
          'Tap to talk, then tap again only after you finish. If you hold the button instead, let go after you finish. Move somewhere quieter and keep the phone close to your mouth.',
        ],
      },
      {
        id: 'credit',
        q: 'It says "out of credit" or "lots of people are talking"',
        a: [
          '"Used up its translation credit" means the Saath server has run out of Sarvam credit for now. Try again later.',
          '"Lots of people are talking right now" means too many requests at once. Wait a few seconds and send it again.',
        ],
      },
      {
        id: 'not-joined',
        q: "The other person hasn't joined",
        a: [
          [
            'Check they opened your link, or typed the same 6-character code. Codes never use 0, O, 1 or I.',
            'If it is their first time, they need to add their name and language before the call opens.',
            'The top of the call says "Waiting for family" until they arrive.',
          ],
        ],
      },
      {
        id: 'bad-code',
        q: 'It says "Couldn\'t open call"',
        a: [
          'The code is wrong, the call has ended, or it is already full. Check the code with them, or start a new call from Home.',
        ],
      },
      {
        id: 'reconnecting',
        q: 'It says "Slow connection"',
        a: ['Your connection dropped for a moment. Saath reconnects on its own. If it keeps happening, check your internet.'],
      },
    ],
  },
  {
    id: 'about',
    title: 'About',
    items: [
      {
        id: 'who',
        q: 'Who made Saath?',
        a: [
          'Saath was built for the Sarvam AI Year-End Hackathon 2026, in the "Call Family More" track. Saath (साथ) means "together".',
        ],
      },
      {
        id: 'products',
        q: 'Which Sarvam products does it use?',
        a: [
          [
            'Saaras v4: speech to text, also live while you talk',
            'Sarvam-Translate: translation',
            'DeepSeek V4.1 Flash on Sarvam: translates later turns using the ones before them',
            'Language Identification: notices when you switch language',
            'Transliteration: Roman-script captions',
            'Instant Voice Cloning: your own voice',
            'Bulbul v4 Flash: the standard voice and "Read it to me"',
            'Sarvam 105B: call memories, wishes and memory book recaps',
            'Sarvam Vision: reads photos shared in a call',
            'Sarvam Prism: care notes after a call',
            'Sarvam Dictate: voice letters',
            'Voice Agents: the hands-free call with Dost, our AI friend',
            'Mayura: puts a wish into their language',
          ],
        ],
      },
    ],
  },
]

/** All the searchable text of one item, lower-cased. */
export function itemText(item: FaqItem): string {
  return [item.q, ...item.a.flat()].join(' ').toLowerCase()
}

/** True when every word of the query appears somewhere in the item. */
export function matchesQuery(item: FaqItem, query: string): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  if (words.length === 0) return true
  const text = itemText(item)
  return words.every((w) => text.includes(w))
}
