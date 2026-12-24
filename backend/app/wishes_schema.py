"""Creates the wish, family-date and memory-book tables on start (hooked into Database.init)."""

from __future__ import annotations

import sqlite3


def init_schema(c: sqlite3.Connection) -> None:
    from .memory_book import init_schema as init_book
    from .wishes import init_schema as init_wishes

    init_wishes(c)
    init_book(c)
