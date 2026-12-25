"""Fill a fresh Saath database with a believable demo family, so the app looks alive
in a demo without a single Sarvam call or any credit spent.

    python scripts/seed_demo.py                  # uses SAATH_DB_PATH, else backend/saath.db
    python scripts/seed_demo.py --db /tmp/demo.db
    python scripts/seed_demo.py --reset          # delete that database file first

With Docker (the image holds only backend/, so mount this folder in):

    docker compose run --rm -v "$PWD/scripts:/app/scripts:ro" saath python /app/scripts/seed_demo.py

The family: Aryan (English) is the person using the app; Nani (Tamil), Papa (Hindi) and
Didi (Bengali). It writes past calls with both sides of every line in the right script,
call memories, a weekly streak, voice notes, voice letters, care notes, a shared recipe photo,
birthdays, two voice wishes, a cached memory-book recap, Nani in easy mode (big text, four
family buttons) and a weekly Sunday 7 pm call planned between Aryan and Nani. No audio files
are written: the app shows those items without a play button, and "Read it to me" on a
letter makes its audio on demand (that one call does use credit with a real key).

At the end it prints a line to paste in the browser console to sign in as Aryan, and one
for Nani (use a second browser or a private window to be her). Each line carries a fresh
session token, good for 90 days; run the script again for new ones.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[1] / "backend"
sys.path.insert(0, str(BACKEND))

from app.db import Database, new_room_code  # noqa: E402

DEFAULT_THRESHOLD = 0.6
# Nani uses easy mode; Aryan plans a Sunday 7 pm (IST) call with her.
EASY_MODE = ("Nani",)
SCHEDULE = {"owner": "Aryan", "with": "Nani", "weekdays": "6", "time": "19:00", "tz_offset": 330,
            "note": "Ask about the knee and what the doctor said"}


def iso(dt: datetime) -> str:
    return dt.astimezone(timezone.utc).isoformat(timespec="seconds")


def ago(days: float, hour_utc: int = 14, minute: int = 30) -> datetime:
    """A time some days back, in the early evening in India (14:30 UTC is 20:00 IST)."""
    base = datetime.now(timezone.utc).replace(hour=hour_utc, minute=minute, second=0, microsecond=0)
    return base - timedelta(days=days)


PEOPLE = [
    ("Aryan", "en-IN"),
    ("Nani", "ta-IN"),
    ("Papa", "hi-IN"),
    ("Didi", "bn-IN"),
]

# Each call: who, when, the lines (speaker, said, heard by the other), the memory, the care check.
# Lines are (speaker name, original text in the speaker's language, translation in the listener's).
CALLS = [
    {
        "with": "Nani",
        "days": 2,
        "lines": [
            ("Aryan", "Hi Nani! How is your knee now? Did you go to the doctor?",
             "வணக்கம் பாட்டி! இப்போது உங்கள் முழங்கால் எப்படி இருக்கிறது? டாக்டரிடம் போனீர்களா?"),
            ("Nani", "முழங்கால் இன்னும் கொஞ்சம் வலிக்கிறது. நாளை டாக்டரைப் பார்க்கப் போகிறேன்.",
             "My knee still hurts a little. I am going to see the doctor tomorrow."),
            ("Aryan", "Please take rest. I will visit you for Pongal, I promise.",
             "தயவுசெய்து ஓய்வு எடுங்கள். பொங்கலுக்கு உங்களைப் பார்க்க வருவேன், சத்தியமாக."),
            ("Nani", "சரி கண்ணா. உனக்குப் பிடித்த அதிரசம் செய்து வைக்கிறேன்.",
             "Okay dear. I will make your favourite adhirasam."),
        ],
        "summary": "Aryan asked Nani about her knee, which still hurts a little; she is seeing the doctor "
                   "tomorrow. Aryan promised to visit for Pongal, and Nani will make Aryan's favourite adhirasam.",
        "follow_ups": ["What did the doctor say about your knee?", "Is the adhirasam ready for Pongal?",
                       "Are you getting enough rest?"],
        "mood": "warm",
        # kind: (probability, about, index of the line to quote or None)
        "care": {"health": (0.86, "Nani", 1), "follow_up": (0.78, "Aryan", 2),
                 "low_mood": (0.12, None, None), "safety": (0.04, None, None)},
    },
    {
        "with": "Papa",
        "days": 5,
        "lines": [
            ("Papa", "आर्यन, परीक्षा कैसी रही? और खाना समय पर खाना, ठीक है?",
             "Aryan, how did the exams go? And eat your meals on time, okay?"),
            ("Aryan", "The exams went well, Papa. You'll get the fee receipt from me by Friday.",
             "परीक्षा अच्छी रही, पापा। फीस की रसीद शुक्रवार तक आपको मिल जाएगी।"),
            ("Papa", "बहुत बढ़िया। तुम्हारी मम्मी तुम्हें बहुत याद करती है। घर कब आने का प्लान है?",
             "Very good. Your mummy misses you a lot. When are you planning to come home?"),
            ("Aryan", "In January. First Pongal at Nani's, then home.",
             "जनवरी में। पहले नानी के यहाँ पोंगल, फिर घर।"),
        ],
        "summary": "Aryan told Papa the exams went well and that the fee receipt will reach Papa by Friday. "
                   "Papa said Mummy misses Aryan a lot; Aryan plans to come home in January, after Pongal at Nani's.",
        "follow_ups": ["Did the fee receipt reach you?", "How is Mummy doing?",
                       "What should we cook when I'm home in January?"],
        "mood": "loving",
        "care": {"follow_up": (0.74, "Aryan", 1), "low_mood": (0.41, None, None),
                 "health": (0.08, None, None), "safety": (0.03, None, None)},
    },
    {
        "with": "Didi",
        "days": 12,
        "lines": [
            ("Didi", "আমার নতুন চাকরিটা দারুণ চলছে! কিন্তু এখানে খুব একা লাগে।",
             "My new job is going great! But I feel very lonely here."),
            ("Aryan", "That's amazing, Didi! Let's do a video call every Sunday.",
             "দারুণ খবর দিদি! চলো প্রতি রবিবার একটা ভিডিও কল করি।"),
            ("Didi", "হ্যাঁ, সেটা খুব ভালো হবে। রবিবার সন্ধ্যা সাতটায়?",
             "Yes, that would be lovely. Sunday at seven in the evening?"),
            ("Aryan", "Perfect, seven it is.", "একদম, সাতটাই ঠিক।"),
        ],
        "summary": "Didi's new job is going great, but Didi feels lonely in the new city. "
                   "They agreed on a video call every Sunday at 7 pm.",
        "follow_ups": ["How was this week at the new job?", "Have you made any friends there yet?",
                       "Still on for Sunday at seven?"],
        "mood": "hopeful",
        "care": {"low_mood": (0.81, "Didi", 0), "follow_up": (0.66, "Aryan", 1),
                 "health": (0.05, None, None), "safety": (0.02, None, None)},
        "done": ["follow_up"],
    },
    {
        "with": "Nani",
        "days": 19,
        "lines": [
            ("Nani", "இன்று கோயிலுக்குப் போனேன். உனக்காக வேண்டிக்கொண்டேன்.",
             "I went to the temple today. I prayed for you."),
            ("Aryan", "Thank you, Nani. My exams start next week.",
             "நன்றி பாட்டி. என் தேர்வுகள் அடுத்த வாரம் தொடங்குகின்றன."),
        ],
        "summary": "Nani went to the temple and prayed for Aryan, whose exams start next week.",
        "follow_ups": ["Which temple did you go to?", "Did you go with anyone?", "How is the weather there?"],
        "mood": "tender",
    },
    {
        "with": "Papa",
        "days": 26,
        "lines": [
            ("Papa", "आज क्रिकेट मैच देखा? भारत जीत गया!", "Did you watch the cricket match today? India won!"),
            ("Aryan", "Yes! What a finish. I watched it with my hostel friends.",
             "हाँ! क्या शानदार अंत था। मैंने हॉस्टल के दोस्तों के साथ देखा।"),
        ],
        "summary": "Papa and Aryan celebrated India's win in the cricket match; Aryan watched it with hostel friends.",
        "follow_ups": ["Who is your favourite player this season?", "When is the next match?",
                       "Did you watch it at home or with friends?"],
        "mood": "happy",
    },
    {
        "with": "Nani",
        "days": 33,
        "lines": [
            ("Aryan", "Nani, can you tell me the adhirasam recipe?",
             "பாட்டி, அதிரசம் செய்முறையைச் சொல்ல முடியுமா?"),
            ("Nani", "பச்சரிசி மாவு, வெல்லம், ஏலக்காய். பொங்கலுக்கு வந்தால் நானே செய்து காட்டுகிறேன்.",
             "Raw rice flour, jaggery, cardamom. If you come for Pongal, I'll show you myself."),
        ],
        "summary": "Aryan asked Nani for the adhirasam recipe: raw rice flour, jaggery and cardamom. "
                   "Nani offered to show Aryan in person at Pongal.",
        "follow_ups": ["How long do you soak the rice?", "Can we make adhirasam together at Pongal?",
                       "Who taught you this recipe?"],
        "mood": "nostalgic",
        # A photo Nani shared in the call (no image file is seeded, so it shows without a thumbnail).
        "share": {"by": "Nani", "original": "அதிரசம்: பச்சரிசி மாவு 2 கப், வெல்லம் 1 கப், ஏலக்காய் 4.",
                  "translation": "Adhirasam: 2 cups raw rice flour, 1 cup jaggery, 4 cardamoms."},
    },
    {
        "with": "Didi",
        "days": 47,
        "lines": [
            ("Didi", "কাল আমার ইন্টারভিউ। একটু ভয় লাগছে।", "My interview is tomorrow. I'm a little nervous."),
            ("Aryan", "You'll do great, Didi. Call me after!",
             "তুমি দারুণ করবে, দিদি। পরে আমাকে ফোন কোরো!"),
        ],
        "summary": "Didi was nervous about an interview the next day, and Aryan cheered Didi on.",
        "follow_ups": ["How did the interview go?", "When will you hear back?", "What was the hardest question?"],
        "mood": "encouraging",
    },
]

NOTES = [
    # sender, recipient, days ago, original, translation, seconds, read
    ("Nani", "Aryan", 1, "சாப்பிட்டியா கண்ணா? குளிர் அதிகமா இருக்கு, ஸ்வெட்டர் போட்டுக்கோ.",
     "Have you eaten, dear? It's very cold, wear a sweater.", 4.5, False),
    ("Aryan", "Papa", 4, "Reached the hostel, Papa. All good here.",
     "पापा, हॉस्टल पहुँच गए हैं। यहाँ सब ठीक है।", 3.0, True),
    ("Didi", "Aryan", 9, "রবিবার কলের জন্য অপেক্ষা করছি!", "Looking forward to the Sunday call!", 2.5, True),
]

LETTERS = [
    {
        "from": "Nani", "to": "Aryan", "days": 1, "seconds": 96, "read": False,
        "text": "அன்புள்ள ஆர்யன், நீ நலமா? இங்கே எல்லோரும் நலம். தோட்டத்தில் மாமரம் இந்த வருடம் நிறைய "
                "பூத்திருக்கிறது.\n\nபொங்கலுக்கு நீ வருவாய் என்று எல்லோரிடமும் சொல்லிவிட்டேன். உன் தாத்தா "
                "இருந்திருந்தால் மிகவும் சந்தோஷப்பட்டிருப்பார். படிப்பை நன்றாகப் பார்த்துக்கொள், நேரத்திற்குத் "
                "தூங்கு. அன்புடன், பாட்டி.",
        "translation": "Dear Aryan, are you well? Everyone here is fine. The mango tree in the garden has "
                       "flowered a lot this year.\n\nI have told everyone that you are coming for Pongal. Your "
                       "grandfather would have been so happy. Look after your studies and sleep on time. "
                       "With love, Nani.",
    },
    {
        "from": "Aryan", "to": "Didi", "days": 8, "seconds": 52, "read": True,
        "text": "Didi, I'm so proud of you for the new job. I know the first months in a new city are hard. "
                "Remember the Sunday call, and send me photos of your new place! Love, Aryan.",
        "translation": "দিদি, নতুন চাকরির জন্য তোমাকে নিয়ে আমি খুব গর্বিত। জানি নতুন শহরে প্রথম কয়েক মাস "
                       "কঠিন। রবিবারের কলটা মনে রেখো, আর তোমার নতুন বাসার ছবি পাঠিও! ভালোবাসা, আর্যন।",
    },
]


# Birthdays and anniversaries Aryan keeps for family: (who, kind, days from today, year).
DATES = [
    ("Nani", "birthday", 5, 1948),
    ("Papa", "anniversary", 30, 1996),
    ("Didi", "birthday", 70, 1999),
    ("Papa", "birthday", 120, 1968),
]

# Sent wishes: each also lands in the recipient's voice-note inbox, as a real one does.
WISHES = [
    {
        "from": "Aryan", "to": "Papa", "occasion": "diwali", "days": 45, "seconds": 9.0,
        "card_line": "Happy Diwali, Papa!", "card_line_translation": "दिवाली की शुभकामनाएँ, पापा!",
        "text": "Happy Diwali, Papa! I miss the lights at home and Mummy's laddoos. Exams are going well, "
                "and I'll be home in January.",
        "translation": "दिवाली की शुभकामनाएँ, पापा! मुझे घर की रोशनी और मम्मी के लड्डू याद आते हैं। परीक्षा अच्छी "
                       "चल रही है, और मैं जनवरी में घर आऊँगा।",
    },
    {
        "from": "Nani", "to": "Aryan", "occasion": "just_because", "days": 3, "seconds": 8.0,
        "card_line": "உன்னை நினைத்தேன்", "card_line_translation": "Thinking of you",
        "text": "கண்ணா, சும்மா உன்னை நினைத்துக்கொண்டேன். குளிரில் கவனமாக இரு. பொங்கலுக்கு உனக்குப் பிடித்த "
                "அதிரசம் செய்து வைக்கிறேன்.",
        "translation": "Dear, I was just thinking of you. Take care in the cold. I'll make your favourite "
                       "adhirasam for Pongal.",
    },
]

# A month recap Aryan already asked for, so the memory book shows one without credit.
RECAP_WITH = "Nani"
RECAP_TEXT = ("This month you and Nani talked about her knee, and she was off to see the doctor. You promised "
              "to come for Pongal, and she is already planning your favourite adhirasam. She wrote you a letter "
              "about the mango tree flowering, and reminded you to wear a sweater in the cold.")


def yearly(days_ahead: int, year: int) -> tuple[int, int, int]:
    """(month, day, year) of a date some days from today in India; 29 Feb moves to 28 Feb."""
    d = (datetime.now(timezone.utc) + timedelta(hours=5, minutes=30)).date() + timedelta(days=days_ahead)
    return (d.month, 28 if (d.month, d.day) == (2, 29) else d.day, year)


def seed(db_path: Path) -> dict:
    db = Database(db_path)
    db.init()
    with db.tx() as c:
        if c.execute("SELECT COUNT(*) FROM users").fetchone()[0]:
            raise SystemExit(f"{db_path} already has users. Use --reset to start from an empty database.")

    ids: dict[str, int] = {}
    langs = dict(PEOPLE)
    with db.tx() as c:
        for name, lang in PEOPLE:
            cur = c.execute("INSERT INTO users (name, language, created_at) VALUES (?, ?, ?)",
                            (name, lang, iso(ago(60))))
            ids[name] = int(cur.lastrowid)

    for call in CALLS:
        other = call["with"]
        start = ago(call["days"])
        end = start + timedelta(minutes=6 + len(call["lines"]))
        code = new_room_code()
        turn_ids: list[int] = []
        with db.tx() as c:
            c.execute(
                "INSERT INTO rooms (code, host_user_id, guest_user_id, status, created_at, ended_at) "
                "VALUES (?, ?, ?, 'ended', ?, ?)",
                (code, ids["Aryan"], ids[other], iso(start), iso(end)),
            )
            for i, (speaker, said, heard) in enumerate(call["lines"]):
                listener = other if speaker == "Aryan" else "Aryan"
                cur = c.execute(
                    "INSERT INTO turns (room_code, speaker_id, listener_id, source_language, target_language, "
                    "transcript, translation, voice, audio_path, stt_ms, translate_ms, tts_ms, created_at, "
                    "speaker_language) VALUES (?, ?, ?, ?, ?, ?, ?, 'bulbul', NULL, 0, 0, 0, ?, ?)",
                    (code, ids[speaker], ids[listener], langs[speaker], langs[listener], said, heard,
                     iso(start + timedelta(minutes=1 + i)), langs[speaker]),
                )
                turn_ids.append(int(cur.lastrowid))
            c.execute(
                "INSERT INTO calls (room_code, summary, follow_ups_json, mood, fallback, created_at) "
                "VALUES (?, ?, ?, ?, 0, ?)",
                (code, call["summary"], json.dumps(call["follow_ups"], ensure_ascii=False), call["mood"], iso(end)),
            )
            if "care" in call:
                c.execute(
                    "INSERT INTO care_checks (room_code, status, reason, threshold, created_at, finished_at) "
                    "VALUES (?, 'ready', NULL, ?, ?, ?)",
                    (code, DEFAULT_THRESHOLD, iso(end), iso(end)),
                )
                for kind, (p, about, line) in call["care"].items():
                    flagged = p >= DEFAULT_THRESHOLD
                    done = iso(end + timedelta(days=1)) if kind in call.get("done", []) else None
                    c.execute(
                        "INSERT INTO care_notes (room_code, kind, probability, flagged, about_user_id, "
                        "evidence_turn_id, done_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                        (code, kind, p, int(flagged), ids[about] if flagged and about else None,
                         turn_ids[line] if flagged and line is not None else None, done, iso(end)),
                    )
            if "share" in call:
                sh = call["share"]
                sharer = ids[sh["by"]]
                listener = ids["Aryan"] if sh["by"] != "Aryan" else ids[other]
                c.execute(
                    "INSERT INTO shares (room_code, sharer_id, listener_id, kind, mime, file_path, source_language, "
                    "target_language, original_text, translation, truncated, status, created_at) "
                    "VALUES (?, ?, ?, 'image', 'image/jpeg', NULL, ?, ?, ?, ?, 0, 'ready', ?)",
                    (code, sharer, listener, langs[sh["by"]], langs["Aryan" if sh["by"] != "Aryan" else other],
                     sh["original"], sh["translation"], iso(start + timedelta(minutes=3))),
                )

    with db.tx() as c:
        for who, kind, ahead, year in DATES:
            month, day, yr = yearly(ahead, year)
            c.execute(
                "INSERT INTO family_dates (owner_id, other_id, kind, month, day, year, updated_at) "
                "VALUES (?, ?, ?, ?, ?, ?, ?)",
                (ids["Aryan"], ids[who], kind, month, day, yr, iso(ago(30))),
            )
        for w in WISHES:
            at = ago(w["days"], hour_utc=3)
            read = iso(at + timedelta(hours=1))
            cur = c.execute(
                "INSERT INTO voice_notes (sender_id, recipient_id, reply_to_id, source_language, target_language, "
                "transcript, translation, voice, audio_path, duration_ms, created_at, read_at) "
                "VALUES (?, ?, NULL, ?, ?, ?, ?, 'bulbul', NULL, ?, ?, ?)",
                (ids[w["from"]], ids[w["to"]], langs[w["from"]], langs[w["to"]], w["text"], w["translation"],
                 int(w["seconds"] * 1000), iso(at), read),
            )
            c.execute(
                "INSERT INTO wishes (sender_id, recipient_id, occasion, personal_note, style, source_language, "
                "target_language, card_line, card_line_translation, text, translation, translator, fallback, "
                "memories_used, status, voice, audio_path, note_id, created_at, sent_at, read_at) "
                "VALUES (?, ?, ?, '', 'classic-colloquial', ?, ?, ?, ?, ?, ?, 'mayura', 0, 1, 'sent', NULL, NULL, "
                "?, ?, ?, ?)",
                (ids[w["from"]], ids[w["to"]], w["occasion"], langs[w["from"]], langs[w["to"]], w["card_line"],
                 w["card_line_translation"], w["text"], w["translation"], int(cur.lastrowid), iso(at), iso(at), read),
            )

    with db.tx() as c:
        for sender, recipient, days, said, heard, seconds, read in NOTES:
            at = ago(days, hour_utc=4)
            c.execute(
                "INSERT INTO voice_notes (sender_id, recipient_id, reply_to_id, source_language, target_language, "
                "transcript, translation, voice, audio_path, duration_ms, created_at, read_at) "
                "VALUES (?, ?, NULL, ?, ?, ?, ?, 'bulbul', NULL, ?, ?, ?)",
                (ids[sender], ids[recipient], langs[sender], langs[recipient], said, heard, int(seconds * 1000),
                 iso(at), iso(at + timedelta(hours=2)) if read else None),
            )
        for letter in LETTERS:
            at = ago(letter["days"], hour_utc=5)
            c.execute(
                "INSERT INTO letters (sender_id, recipient_id, source_language, target_language, text, raw_transcript, "
                "translation, degraded, duration_ms, chunk_count, voice, audio_path, created_at, read_at) "
                "VALUES (?, ?, ?, ?, ?, '', ?, 0, ?, ?, NULL, NULL, ?, ?)",
                (ids[letter["from"]], ids[letter["to"]], langs[letter["from"]], langs[letter["to"]], letter["text"],
                 letter["translation"], letter["seconds"] * 1000, -(-letter["seconds"] // 28), iso(at),
                 iso(at + timedelta(hours=3)) if letter["read"] else None),
            )
    with db.tx() as c:
        for name in EASY_MODE:
            c.execute("UPDATE users SET easy_mode = 1 WHERE id = ?", (ids[name],))
        c.execute(
            "INSERT INTO call_schedules (owner_id, with_user_id, weekdays, time, tz_offset, note, created_at, "
            "updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            (ids[SCHEDULE["owner"]], ids[SCHEDULE["with"]], SCHEDULE["weekdays"], SCHEDULE["time"],
             SCHEDULE["tz_offset"], SCHEDULE["note"], iso(ago(14)), iso(ago(14))),
        )
    seed_recap(db, ids)
    return ids


def seed_recap(db: Database, ids: dict[str, int]) -> None:
    """Cache Aryan's recap of the newest month with Nani, matched to that month's items."""
    from app import memory_book as mb

    items = mb.filter_items(mb.gather(db, ids["Aryan"], {}), with_id=ids[RECAP_WITH], tz=330)
    if not items:
        return
    month = items[0]["month"]
    month_items = [i for i in items if i["month"] == month]
    mb.save_recap(db, ids["Aryan"], ids[RECAP_WITH], month, "en-IN", text_en=RECAP_TEXT, text=RECAP_TEXT,
                  fallback=False, sig=mb.signature(month_items))


def demo_sessions(db_path: Path, names: tuple[str, ...] = ("Aryan", "Nani")) -> dict[str, dict]:
    """A signed-in session per demo person: {name: {"user": {...}, "token": "..."}}."""
    from app.schemas import user_out
    from app.sessions import create_session

    db = Database(db_path)
    db.init()
    out = {}
    for name in names:
        with db.tx() as c:
            row = c.execute("SELECT * FROM users WHERE name = ? AND deleted_at IS NULL ORDER BY id LIMIT 1",
                            (name,)).fetchone()
        if row:
            out[name] = {"user": user_out(dict(row)), "token": create_session(db, row["id"], "seed_demo.py")}
    return out


def console_line(session: dict) -> str:
    """One line for the browser console that signs this browser in."""
    value = json.dumps(json.dumps(session))  # a JS string literal holding the JSON
    return f"localStorage.setItem('saath.session', {value}); location.reload()"


def main() -> None:
    parser = argparse.ArgumentParser(description="Seed a demo family into a Saath database.")
    parser.add_argument("--db", help="SQLite file (default: SAATH_DB_PATH, else backend/saath.db)")
    parser.add_argument("--reset", action="store_true", help="delete the database file first")
    args = parser.parse_args()

    db_path = Path(args.db or os.environ.get("SAATH_DB_PATH") or BACKEND / "saath.db")
    if args.reset:
        for suffix in ("", "-wal", "-shm"):
            Path(f"{db_path}{suffix}").unlink(missing_ok=True)
    ids = seed(db_path)

    signed = demo_sessions(db_path)
    print(f"Seeded {db_path}: {len(PEOPLE)} people, {len(CALLS)} calls, {len(NOTES)} voice notes, "
          f"{len(LETTERS)} letters, {len(WISHES)} wishes, {len(DATES)} family dates, "
          f"care notes on {sum(1 for c in CALLS if 'care' in c)} calls, a Sunday 7 pm call plan, "
          f"easy mode for {', '.join(EASY_MODE)}.")
    print("Sign in as Aryan: open the app, then paste this in the browser console and press Enter:")
    print(f"  {console_line(signed['Aryan'])}")
    print("To be Nani at the same time, do the same in a second browser or a private window:")
    print(f"  {console_line(signed['Nani'])}")
    print("These lines hold sign-in tokens: keep them to yourself, like a password.")


if __name__ == "__main__":
    main()
