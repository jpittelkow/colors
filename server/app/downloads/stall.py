"""Noticing that downloads have stalled (ADR 0023, revised 2026-12-05).

From 2026-11-26 to 2026-12-05 nothing downloaded: YouTube refused every video and the queue took one break after
another. Nobody noticed for nine days, because the only sign was the small activity pill on the parents' page.

Stalled means: videos are waiting, nothing holds them back on purpose (a parent's pause, a full library), and no
download has finished for a day. It is worked out from the database each time it is asked for, so there is no
job that has to keep running for it to be right. The parents' page shows it as a banner and Home Assistant reads
it from its status, so an automation can send a message.
"""
from __future__ import annotations

import time

from ..db import Database
from . import pacing

STALLED_AFTER_S = 24 * 3600  # nothing finished for this long while videos wait: tell a parent
FREE_SINCE = "downloads_free_since"  # when a pause last ended or the library last had room again


def note_free(db: Database, now: float | None = None) -> None:
    """A pause ended or the library has room again. Downloads could not run before this, so the day starts here."""
    db.set_setting(FREE_SINCE, str(time.time() if now is None else now))


def status(db: Database, now: float | None = None) -> dict:
    """Whether downloads have stalled, since when, and why when that is known."""
    now = time.time() if now is None else now
    with db.conn() as c:
        waiting, waiting_since = c.execute(
            "SELECT count(*), min(COALESCE(queued_at, created_at)) FROM jobs WHERE state IN ('queued', 'running')"
        ).fetchone()
        last_done = c.execute("SELECT max(finished_at) FROM jobs WHERE state = 'done'").fetchone()[0]
        err = c.execute("SELECT error FROM jobs WHERE state IN ('queued', 'running') AND error <> '' "
                        "ORDER BY started_at DESC LIMIT 1").fetchone()
    held = db.get_setting("downloads_paused") == "1" or db.get_setting("storage_full") == "1"
    # The day counts from the last moment something moved: a download finished, the oldest waiting video went into
    # the queue, or a parent's pause (or a full library) ended.
    since = max(last_done or 0, waiting_since or 0, float(db.get_setting(FREE_SINCE) or 0))
    stalled = bool(waiting) and not held and now - since >= STALLED_AFTER_S
    break_until = pacing.blocked_until(db, now)
    # YouTube is the reason while a break runs, or when the last "not a bot" answer is less than a day old.
    youtube = bool(break_until) or now - float(db.get_setting(pacing.AT) or 0) < pacing.STREAK_S
    return {
        "stalled": stalled,
        "waiting": waiting,
        "since": since if stalled else None,
        "hours": round((now - since) / 3600, 1) if stalled else None,
        "reason": "youtube" if youtube else "",
        "breaks": int(db.get_setting(pacing.COUNT) or 0) if youtube else 0,  # breaks in a row
        "break_until": break_until or None,
        "last_error": (err["error"] if err else "").removeprefix("ERROR: ")[:160],
    }


def message(st: dict) -> str:
    """The stall in a few plain sentences, for a notification. Empty when nothing has stalled. Kept under 255
    characters: Home Assistant holds no longer text in a sensor."""
    if not st["stalled"]:
        return ""
    hours = st["hours"]
    lasted = f"{round(hours)} hours" if hours < 48 else f"{round(hours / 24)} days"
    n = st["waiting"]
    text = f"Nothing has downloaded for {lasted}. {n} video{' is' if n == 1 else 's are'} waiting."
    if st["reason"] == "youtube":
        b = st["breaks"]
        text += " YouTube keeps refusing" + (f": {b} break{'' if b == 1 else 's'} in a row." if b else ".")
    elif st["last_error"]:
        text += f" Last error: {st['last_error']}"
    return text[:250]
