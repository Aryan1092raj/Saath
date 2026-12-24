"""Creates the care-note and voice-letter tables on start (hooked into Database.init)."""

from __future__ import annotations

import sqlite3


def init_schema(c: sqlite3.Connection) -> None:
    from .care import init_schema as init_care
    from .letters import init_schema as init_letters

    init_care(c)
    init_letters(c)
