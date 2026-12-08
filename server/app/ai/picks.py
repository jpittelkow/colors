"""The "Picked for you" row: the model may only put approved, visible videos in an order (ADR 0034).

What goes in is the profile's visible list from the pipeline (ADR 0022), without the time steps, which apply again
when the row is drawn. What comes back is a list of ids; any id that was not in the input is dropped.

When he can see more videos than the model is shown, the ones shown are a mix (2026-12-07): his favourites, a fresh
sample from the channels he plays most whatever their age, the newest, and a few from everywhere else. Before, it was
the newest 150 only, so once the library grew past that the old videos of his favourite channels were never picked.
"""
from __future__ import annotations

import json
import random
import re
import time
from dataclasses import dataclass, field

from ..db import Database
from ..rules import pipeline
from . import openrouter, people

SYSTEM = (
    "You arrange a short row of videos for a young child, like a calm 'picked for you' shelf. You get the videos "
    "this child is allowed to watch, with ids, the channels they play most, and what they watched lately. Choose up "
    "to 20 ids from the list and order them: mostly things like what they enjoy, some variety from other channels, "
    "unwatched before watched, no near-duplicates side by side. Use only ids from the list. Answer only with JSON: "
    "{\"order\": [ids]}."
)

MAX_CANDIDATES = 150
ROW = 20
# Steps that depend on the clock; the row is filtered by them when it is drawn, not when it is built.
TIME_STEPS = ("open", "fits")
ALL_VISIBLE = 20000  # read the whole visible library, then choose from it
LATELY_DAYS = 60  # what "lately" means for his channels and his replays
TOP_CHANNELS = 6
# How many of the 150 each part gets when there are more to choose from. A part with fewer leaves its room to the
# last one, a sample of everything else.
AGAIN, HIS_CHANNELS, NEWEST = 15, 70, 35


@dataclass
class Candidates:
    items: list  # the rows offered to the model, in the order it sees them
    channels: list[tuple[str, int]] = field(default_factory=list)  # his most played channels lately: (title, plays)
    plays: dict[int, int] = field(default_factory=dict)  # item id -> times he started it lately, when more than once


def candidates(conn, profile_id: int, rng: random.Random | None = None) -> Candidates:
    """The videos the model may order. All of them while they fit; otherwise a mix, chosen afresh at each build."""
    rng = rng or random.Random()
    visible = pipeline.visible_items(conn, profile_id, order="new", limit=ALL_VISIBLE, skip=TIME_STEPS)
    since = time.time() - LATELY_DAYS * 86400
    by_channel = conn.execute(
        "SELECT i.container_id, c.title, count(*) AS n FROM events e JOIN items i ON i.id = e.item_id "
        "JOIN containers c ON c.id = i.container_id WHERE e.profile_id = ? AND e.type = 'started' AND e.ts > ? "
        "GROUP BY i.container_id ORDER BY n DESC, c.title LIMIT ?", (profile_id, since, TOP_CHANNELS)).fetchall()
    if not by_channel:  # nothing lately: what he has watched at all
        by_channel = conn.execute(
            "SELECT i.container_id, c.title, count(*) AS n FROM watch_state w JOIN items i ON i.id = w.item_id "
            "JOIN containers c ON c.id = i.container_id WHERE w.profile_id = ? "
            "GROUP BY i.container_id ORDER BY n DESC, c.title LIMIT ?", (profile_id, TOP_CHANNELS)).fetchall()
    plays = {r[0]: r[1] for r in conn.execute(
        "SELECT item_id, count(*) FROM events WHERE profile_id = ? AND type = 'started' AND ts > ? "
        "GROUP BY item_id HAVING count(*) > 1", (profile_id, since))}
    out = Candidates(visible, [(r["title"], r["n"]) for r in by_channel], plays)
    if len(visible) <= MAX_CANDIDATES:
        return out  # all of it, newest first, as before

    chosen: dict[int, object] = {}  # id -> row, in the order chosen

    def take(rows, n):
        for r in rows:
            if n <= 0 or len(chosen) >= MAX_CANDIDATES:
                return
            if r["id"] not in chosen:
                chosen[r["id"]] = r
                n -= 1

    # 1. What he plays again and again.
    take(sorted((r for r in visible if r["id"] in plays), key=lambda r: -plays[r["id"]]), AGAIN)
    # 2. His channels, in proportion to how much he plays each: videos he hasn't watched, any age, a new sample
    #    each time, so over a few builds every one of them gets its turn.
    total = sum(r["n"] for r in by_channel)
    for r in by_channel:
        fresh = [v for v in visible if v["container_id"] == r["container_id"] and not v["watched"]]
        rng.shuffle(fresh)
        take(fresh, max(5, round(HIS_CHANNELS * r["n"] / total)))
    # 3. The newest, as before. 4. A sample of everything else, for variety.
    take(visible, NEWEST)
    rest = [v for v in visible if v["id"] not in chosen]
    rng.shuffle(rest)
    take(rest, MAX_CANDIDATES)
    out.items = list(chosen.values())
    rng.shuffle(out.items)  # no part sits at the top of the list the model reads
    return out


def build(db: Database, profile_id: int, label: str) -> int:
    """Ask the model for one profile's row and cache it. Returns how many ids were kept."""
    with db.conn() as c:
        cand = candidates(c, profile_id)
        recent = c.execute(
            "SELECT i.title FROM events e JOIN items i ON i.id = e.item_id WHERE e.profile_id = ? "
            "AND e.type = 'started' ORDER BY e.ts DESC LIMIT 20", (profile_id,)).fetchall()
    items = cand.items
    if not items:
        return 0
    def line(r) -> str:
        s = f"{r['id']} | {r['title']} | {r['container_title']} | {round(r['duration_s'] / 60)} min"
        if r["watched"]:
            s += " | watched"
        if r["id"] in cand.plays:
            s += f" | played {cand.plays[r['id']]} times lately"
        return s

    lines = [line(r) for r in items]
    user = (f"{label}.\nChannels played most: " + (", ".join(f"{t} ({n} plays)" for t, n in cand.channels) or "none yet")
            + "\nRecently started: " + ("; ".join(r["title"] for r in recent) or "nothing yet")
            + "\n\nVideos (id | title | channel | length):\n" + "\n".join(lines))
    allowed = {r["id"] for r in items}
    for attempt in (1, 2):  # now and then a reply is unusable; the next one usually isn't (2026-11-24)
        try:
            # 400 was enough for 20 ids until a big import made the list long; the reply then stopped mid-list.
            answer = openrouter.chat(db, "picks", SYSTEM, user, max_tokens=1200)
            got = answer.get("order") or []
        except openrouter.AIError as exc:
            # A reply cut off mid-list still names ids in order: keep the ones that were offered.
            got = [int(x) for x in re.findall(r"\d+", exc.text.split("order", 1)[-1])] if exc.text else []
            if not any(g in allowed for g in got):
                if attempt == 2 or not exc.replied:  # no reply at all (key, cap, network): asking again won't help
                    raise
                continue
        break
    order = []
    for x in got:
        try:
            i = int(x)
        except (TypeError, ValueError):
            continue
        if i in allowed and i not in order:  # anything not offered is thrown away
            order.append(i)
    order = order[:ROW]
    with db.conn() as c:
        c.execute(
            "INSERT INTO picks (profile_id, item_ids, built_at, by_ai) VALUES (?, ?, ?, 1) "
            "ON CONFLICT (profile_id) DO UPDATE SET item_ids = excluded.item_ids, built_at = excluded.built_at, "
            "by_ai = 1", (profile_id, json.dumps(order), time.time()))
    return len(order)


def run(db: Database, job=None) -> str:
    with db.conn() as c:
        kids = [k for k in people.labels(c)
                if c.execute("SELECT picks_on FROM profiles WHERE id = ?", (k["id"],)).fetchone()[0]]
    done = []
    for k in kids:
        if job and job.stopped():
            break
        if job:
            job.note(f"Arranging {k['label']}'s row")
        done.append(build(db, k["id"], people.label_text(k)))
    return f"Rows rebuilt for {len(done)} profiles" if done else "No profiles with the row switched on"


def row(conn, db: Database, profile_id: int, visible: list) -> list:
    """The row as drawn: cached order filtered by what is visible right now, else the rule-based order."""
    on = conn.execute("SELECT picks_on FROM profiles WHERE id = ?", (profile_id,)).fetchone()
    if not openrouter.is_on(db) or not on or not on[0]:
        return []
    by_id = {r["id"]: r for r in visible}
    got = conn.execute("SELECT item_ids FROM picks WHERE profile_id = ?", (profile_id,)).fetchone()
    picked = []
    if got:
        try:
            picked = [by_id[i] for i in json.loads(got["item_ids"]) if i in by_id]
        except (ValueError, TypeError):
            picked = []
    if len(picked) >= 4:
        return picked
    # Fallback (ADR 0034): the rule-based "Up next" order, unwatched first.
    return sorted(visible, key=lambda r: r["watched"])[:ROW]
