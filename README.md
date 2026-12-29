# Saath · साथ

[![Checks](https://github.com/Aryan1092raj/Saath/actions/workflows/checks.yml/badge.svg)](https://github.com/Aryan1092raj/Saath/actions/workflows/checks.yml)

A translator app gives you a stranger's voice. Saath keeps yours.

Sarvam Year-End Hackathon · Track: **Call Family More** · Solo build by **Aryan Raj**

- Live app: https://saath.llm-atlas.workers.dev
- Demo video (1 minute 32 seconds, with captions): https://saath.llm-atlas.workers.dev/demo.mp4

![A translated call: Nani types in Tamil and Aryan hears English](docs/screenshots/live-call.jpg)

## Try it alone in one minute

| Do this | You should see |
|---|---|
| Tap **Try a demo call**, then **Join with audio** | Dost, our AI, says hello in Hindi and you hear it in English. You don't need an account |
| Tap the big button, say a line in English, and tap again | Dost answers what you said. The line under each turn shows how long Sarvam took |
| Tap **End call** twice | A short memory of the call, and what to ask next time |

No microphone? Type instead.

## Why Saath

| Question | Answer |
|---|---|
| Does it work? | Yes. The app is live. Two people can start a call from a link and hear each other in their own languages. More than 1,300 automated tests cover the server and the client. |
| How deep is Sarvam in it? | Thirteen Sarvam services do the main work. One spoken turn uses speech to text, translation and a cloned voice. Without Sarvam there is no call. |
| Who needs it? | Grandchildren and grandparents who do not share a comfortable language. The resolution is "call family more". |
| What is new? | Your family hears **your own voice** in **their language**. Then Saath remembers the call and tells you what to ask next time. |
| Is it easy to use? | A guest needs only a link. Easy mode has large buttons and large text. The page has four themes in light and dark. |

## The problem

Many families do not share one comfortable language. A grandchild speaks English and a grandmother speaks Tamil. Their calls become short. Then the calls stop.

## What Saath does

- **Translated calls:** You speak your language. Your family hears their language, in your voice if you clone it.
- **Dost, an AI friend:** When no one is free, you can talk to Dost hands-free with live captions. Dost says it is an AI. If someone sounds unsafe, Saath shows the 112 and 14416 helplines.
- **Live mode and video:** You can talk without touching a button. You can also turn on video.
- **Weak networks:** If Live mode loses its connection, Saath keeps up to 30 seconds of your speech and sends it after it reconnects. If a voice cannot be made, your device reads the line aloud when it has a voice for that language.
- **Group calls:** A call can have up to eight people. Each person hears only their own language.
- **Shared photos:** Saath reads the text in a photo or a one-page PDF. Each person sees it in their language.
- **Chat language:** You can type the way you do on WhatsApp, such as "kr rhe ho" or "brb". Saath translates what you mean.
- **Call memory:** After a call, Saath saves a summary. A long call gets a longer summary. It suggests up to three questions for the next call.
- **Care notes:** Saath shows a note when a call may contain a health problem, a low mood, a promise or a safety worry.
- **Letters and wishes:** You speak a letter or choose an occasion. Saath writes the text, translates it and reads it aloud. You can seal a letter until a date.
- **Memory book:** One timeline keeps your calls, notes, letters, photos and wishes. Saath reads a monthly recap aloud.
- **Contacts:** Everyone has a Saath link that keeps working. Someone who opens it asks to add you, and you accept or decline. From Contacts you can call, chat, write a letter, plan a call or save the person to your phone.
- **Planning:** You can plan weekly calls and find a time that is free for everyone.
- **A weekly plan from Cowork:** You connect your own Sarvam Cowork agent in Settings. It reads your family week (who you have not called, planned calls, birthdays) and can write you a plan on a schedule. It never sees what was said in calls.
- **Ask Saath:** You say what you want. Saath prepares a call, note, letter or plan. Then you confirm it.
- **Voice check:** Saath looks for the Sarvam voice cloning watermark in a clip.
- **Easy mode:** Grandparents get large buttons and large text. Calls ring while Saath is open on the screen.

![The home screen in the four light themes: Ember, Fern, Bloom and Dusk](docs/screenshots/themes.jpg)

## Languages

You can speak, read and hear calls in 11 languages: Hindi, Tamil, Telugu, Bengali, Marathi, Gujarati, Kannada, Malayalam, Punjabi, Odia and Indian English. The list is in [`client/src/lib/languages.ts`](client/src/lib/languages.ts).

## Sarvam products used

The code that calls Sarvam is in [`backend/app/sarvam/`](backend/app/sarvam/). Ask Saath calls Sarvam 105B from [`backend/app/assistant.py`](backend/app/assistant.py).

| Product | Use in Saath |
|---|---|
| Saaras v4 | Changes speech to text ([`real.py`](backend/app/sarvam/real.py)) |
| Sarvam-Translate | Translates calls, notes and letters ([`real.py`](backend/app/sarvam/real.py)) |
| DeepSeek V4.1 Flash (Token Factory) | Translates call turns with the earlier turns as context ([`real.py`](backend/app/sarvam/real.py)) |
| Mayura | Translates wishes in a selected tone ([`real.py`](backend/app/sarvam/real.py)) |
| Language Identification | Finds the language of a turn or a photo ([`real.py`](backend/app/sarvam/real.py)) |
| Bulbul v4 Flash | Speaks the translation when there is no cloned voice ([`real.py`](backend/app/sarvam/real.py)) |
| Instant Voice Cloning | Speaks the translation in your voice ([`real.py`](backend/app/sarvam/real.py)) |
| Sarvam 105B | Writes call summaries, questions, wishes and monthly recaps. Runs Ask Saath. Also translates a turn when DeepSeek is slow or busy ([`real.py`](backend/app/sarvam/real.py), [`assistant.py`](backend/app/assistant.py)) |
| Transliteration | Writes captions in Roman script ([`real.py`](backend/app/sarvam/real.py)) |
| Document AI (Sarvam Vision) | Reads a shared photo or a one-page PDF ([`real.py`](backend/app/sarvam/real.py)) |
| Sarvam Prism | Gives the probability for each care note and does the safety checks for Dost ([`real.py`](backend/app/sarvam/real.py)) |
| Sarvam Dictate | Changes a spoken letter to clean text ([`real.py`](backend/app/sarvam/real.py)) |
| Voice Agents | Runs the hands-free call with Dost, our AI friend ([`dost_live.py`](backend/app/routes/dost_live.py)) |

Cowork reads Saath through a small MCP server in [`backend/app/routes/cowork.py`](backend/app/routes/cowork.py). To connect it:

1. In Saath, open **Settings** and select **Connect Cowork**. Copy the server address and the key.
2. In Cowork, open **Connectors**, add your own connector with that address and key, and test it.
3. Attach the connector to an agent and schedule a task, such as "Every Sunday, use Saath to plan my family calls for the week."

## Test the live app

If you are alone, start with the one-minute steps at the top. To try another language, enter a name, select **Start a call** and then **Talk to Dost, our AI**.

To talk hands-free in one language, select **Call Dost** at the foot of the page.

**With two devices:**

You need two devices, or two browser windows with separate profiles. Use headphones if both are in one room.

1. Open https://saath.llm-atlas.workers.dev on the first device. Enter a name and select English.
2. Record your voice, or skip this step. If you skip it, Saath uses a standard voice.
3. Select **Start a call**. Then select **Share link** and send the link to the second device.
4. Open the link on the second device. Enter a different name and select Tamil or Hindi.
5. Tap the large button, speak one sentence and tap it again. You can also hold it while you speak. The second device plays the translation.
6. Reply from the second device. Then select **End call** to see the call summary.
7. On the home screen, open **Ask Saath** and type "Write a letter to Nani".

## Cost

We translated the same 24 turns with eight settings and did the full test three times. The cost and the score are averages. The time is the middle one of the three runs. A model that is not in the test (GPT-OSS 120B) gave each translation a score from 1 to 5. The cost comes from the tokens that Sarvam reported and the list prices.

| Setting | Cost for 1,000 turns | Median time | Score |
|---|---|---|---|
| Sarvam 105B, last 3 turns, no reasoning | ₹1.57 | 0.25 s | 3.69 |
| DeepSeek V4.1 Flash, no context | ₹3.75 | 1.32 s | 4.04 |
| **DeepSeek V4.1 Flash, last 3 turns, no reasoning (in use)** | **₹4.24** | **0.67 s** | **4.25** |
| DeepSeek V4.1 Flash, full call as context | ₹3.98 | 2.54 s | 4.14 |
| GLM 5.3 Flash, last 3 turns, low reasoning | ₹8.63 | 1.07 s | 3.95 |
| Gemma 4, last 3 turns, no reasoning | ₹10.65 | 0.31 s | 3.78 |
| DeepSeek V4.1 Flash, last 3 turns, default reasoning | ₹17.09 | 2.32 s | 4.05 |
| Sarvam-Translate, one line at a time | ₹99.42 | 1.22 s | 2.79 |

What the test shows about our choices:

- **Model:** DeepSeek V4.1 Flash costs 60% less than Gemma 4.
- **Reasoning off:** This costs 75% less than the default setting and the score did not go down.
- **Three turns of context:** The score is higher than with no context. The full call scored no better and it was slower.
- **Chat model, not a line translator:** This costs 96% less than Sarvam-Translate.

Sarvam 105B is cheaper and faster, but DeepSeek had the best average score. In one run every DeepSeek setting took about 7 to 10 seconds for a line. So Saath waits up to 3 seconds for DeepSeek, then up to 3 seconds for Sarvam 105B. If both fail, Sarvam-Translate does the turn. The test is in [`backend/evals/cost.py`](backend/evals/cost.py). The results are in [`cost_results.json`](backend/evals/cost_results.json), [`cost_results_2.json`](backend/evals/cost_results_2.json) and [`cost_results_3.json`](backend/evals/cost_results_3.json).

Call summaries use Sarvam 105B. It has the lowest list price of the models that can write text.

Translation is now a small part of the cost. At list prices, a turn of 5 seconds and 50 characters costs about ₹0.04 for speech to text, ₹0.004 for translation and ₹0.10 for the voice.

Saath also limits its cost in these ways:

- In a group call, listeners who share a language share one translation.
- Each request has a token limit.
- The server stops new Sarvam calls after a daily limit (`SAATH_DAILY_CALL_CAP`).

## Setup

You need Docker and a Sarvam API key.

1. Copy the settings file: `cp .env.example .env`
2. Set `SARVAM_API_KEY` in `.env`. The hands-free call with Dost also needs `SARVAM_AGENTS_API_KEY` and your own agent's address in `backend/app/routes/dost_live.py`.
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

Licence: [MIT](LICENSE).
