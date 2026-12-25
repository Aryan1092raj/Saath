# Saath · साथ

**Talk to your family in their language, in your own voice.**

Sarvam Year-End Hackathon · Track: **Call Family More** · Solo build by **Aryan Raj**

- Live app: https://saath.llm-atlas.workers.dev
- Demo video: _TODO: add link_

## The problem

Many families do not share one comfortable language. A grandchild speaks English and a grandmother speaks Tamil. Their calls become short, and then the calls stop.

## What Saath does

- **Translated calls:** You speak your language. Your family hears their language, in your voice if you clone it.
- **Live mode and video:** You can talk without holding a button. You can also turn on video.
- **Group calls:** A call can have up to eight people. Each person hears only their own language.
- **Shared photos:** Saath reads the text in a photo or a one-page PDF. Each person sees it in their language.
- **Call memory:** After a call, Saath saves a summary. It suggests up to three questions for the next call.
- **Care notes:** Saath shows a note when a call may contain a health problem, a low mood, a promise or a safety worry.
- **Letters and wishes:** You speak a letter or choose an occasion. Saath writes the text, translates it and reads it aloud. You can seal a letter until a date.
- **Memory book:** One timeline keeps your calls, notes, letters, photos and wishes. Saath reads a monthly recap aloud.
- **Planning:** You can plan weekly calls and find a time that is free for everyone.
- **Ask Saath:** You say what you want. Saath prepares a call, note, letter or plan, and you confirm it.
- **Voice check:** Saath looks for the Sarvam voice cloning watermark in a clip.
- **Easy mode:** Grandparents get large buttons and large text. Calls ring while Saath is open on the screen.

![Home screen with the next planned call](docs/screenshots/home.jpg)

## Sarvam products used

The code that calls Sarvam is in [`backend/app/sarvam/`](backend/app/sarvam/). Ask Saath calls Sarvam 105B from [`backend/app/assistant.py`](backend/app/assistant.py).

| Product | Use in Saath |
|---|---|
| Saaras v4 | Changes speech to text |
| Sarvam-Translate | Translates calls, notes and letters |
| DeepSeek V4.1 Flash (Token Factory) | Translates later call turns with the earlier turns as context |
| Mayura | Translates wishes in a selected tone |
| Language Identification | Finds the language of a turn or a photo |
| Bulbul v4 Flash | Speaks the translation when there is no cloned voice |
| Instant Voice Cloning | Speaks the translation in your voice |
| Sarvam 105B | Writes call summaries, questions, wishes and monthly recaps. Also runs Ask Saath |
| Transliteration | Writes captions in Roman script |
| Document AI (Sarvam Vision) | Reads a shared photo or a one-page PDF |
| Sarvam Prism | Gives the probability for each care note |
| Sarvam Dictate | Changes a spoken letter to clean text |

## Setup

You need Docker and a Sarvam API key.

1. Copy the settings file: `cp .env.example .env`
2. Set `SARVAM_API_KEY` in `.env`.
3. Start Saath: `docker compose up --build`
4. Open http://localhost:8030.

To try Saath without a key, use the offline mode. This mode has a demo family, sample text and silent audio.

```bash
docker build -t saath .
docker run --rm -p 8030:8000 -e SARVAM_FAKE=1 -e SAATH_SEED_DEMO=1 saath
```

The log prints one line for each demo person. Paste a line in the browser console to open the app as that person.

## Tests

You need Python and Node.js. The tests do not call Sarvam.

```bash
cd backend
python -m venv .venv
.venv/bin/pip install -r requirements.txt
SARVAM_FAKE=1 .venv/bin/python -m pytest -q

cd ../client
npm install
npm test
```

## How it works

The client uses React and Vite. The server uses FastAPI, WebSockets and SQLite. The Sarvam API key stays on the server. The live app runs on an Azure server behind a Cloudflare Worker.

If a voice clip fails, the call continues with translated captions.

## Limits

- A call does not ring if Saath is closed or the phone is locked.
- If you set a Google Gemini or Groq key, Ask Saath uses that service when Sarvam cannot answer.
- Care notes can be wrong. They are not medical advice.
- Saath asks for consent before it clones a voice.
- The server must run as one process.
- Browsers allow the microphone only on HTTPS or `localhost`.
