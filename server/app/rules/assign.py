"""Giving and taking away, many at a time: who a video or a channel is for (ADR 0010, ADR 0046).

A video is for a profile when it is his by name (an item row in `assignments`) or his channel's (a container row),
unless it is held back from him (`held_back`). These functions keep the three in step:

- Give a video: it stops being held back; he gets it by name unless his channel already covers it.
- Take a video away: his by-name row goes; if his channel covers it, the video is held back from him instead.
- Give a channel: a channel row. Videos held back from him stay held back; a parent did that on purpose.
- Take a channel away: he sees nothing of it any more, so his by-name rows and held-back rows for it go too.

`before` reads what is there for Undo, and `restore` puts it back.
"""
from __future__ import annotations

import sqlite3
from typing import Iterable, Iterator

CHUNK = 500  # ids per statement: well under SQLite's limit on parameters, whatever the build


def _chunks(ids: Iterable[int]) -> Iterator[list[int]]:
    ids = list(dict.fromkeys(int(x) for x in ids))
    for at in range(0, len(ids), CHUNK):
        yield ids[at:at + CHUNK]


def _marks(ids: list[int]) -> str:
    return ",".join("?" * len(ids))


def _in_channels(ids: list[int]) -> str:
    return f"(SELECT id FROM items WHERE container_id IN ({_marks(ids)}))"


def change(
    c: sqlite3.Connection, profile_id: int, *, item_ids: Iterable[int] = (), container_ids: Iterable[int] = (),
    on: bool,
) -> None:
    """Give these videos and channels to one profile (`on`), or take them away. Ids that no longer exist are skipped."""
    p = profile_id
    for ids in _chunks(container_ids):
        if on:
            c.execute(f"INSERT OR IGNORE INTO assignments (profile_id, container_id) "
                      f"SELECT ?, id FROM containers WHERE id IN ({_marks(ids)})", (p, *ids))
        else:
            c.execute(f"DELETE FROM assignments WHERE profile_id = ? AND container_id IN ({_marks(ids)})", (p, *ids))
            c.execute(f"DELETE FROM assignments WHERE profile_id = ? AND item_id IN {_in_channels(ids)}", (p, *ids))
            c.execute(f"DELETE FROM held_back WHERE profile_id = ? AND item_id IN {_in_channels(ids)}", (p, *ids))
    his_channel = "EXISTS (SELECT 1 FROM assignments a WHERE a.profile_id = ? AND a.container_id = i.container_id)"
    for ids in _chunks(item_ids):
        if on:
            c.execute(f"DELETE FROM held_back WHERE profile_id = ? AND item_id IN ({_marks(ids)})", (p, *ids))
            c.execute(f"INSERT OR IGNORE INTO assignments (profile_id, item_id) SELECT ?, i.id FROM items i "
                      f"WHERE i.id IN ({_marks(ids)}) AND NOT {his_channel}", (p, *ids, p))
        else:
            c.execute(f"DELETE FROM assignments WHERE profile_id = ? AND item_id IN ({_marks(ids)})", (p, *ids))
            c.execute(f"INSERT OR IGNORE INTO held_back (profile_id, item_id) SELECT ?, i.id FROM items i "
                      f"WHERE i.id IN ({_marks(ids)}) AND {his_channel}", (p, *ids, p))


def before(
    c: sqlite3.Connection, profile_id: int, *, item_ids: Iterable[int] = (), container_ids: Iterable[int] = (),
) -> dict:
    """What this profile has on these videos and channels right now: channel rows, by-name rows and held-back
    rows. For channels that includes their videos, because taking a channel away clears those too."""
    p = profile_id
    was: dict[str, list[int]] = {"containers": [], "items": [], "held": []}
    for ids in _chunks(container_ids):
        was["containers"] += [r[0] for r in c.execute(
            f"SELECT container_id FROM assignments WHERE profile_id = ? AND container_id IN ({_marks(ids)})", (p, *ids))]
        was["items"] += [r[0] for r in c.execute(
            f"SELECT item_id FROM assignments WHERE profile_id = ? AND item_id IN {_in_channels(ids)}", (p, *ids))]
        was["held"] += [r[0] for r in c.execute(
            f"SELECT item_id FROM held_back WHERE profile_id = ? AND item_id IN {_in_channels(ids)}", (p, *ids))]
    for ids in _chunks(item_ids):
        was["items"] += [r[0] for r in c.execute(
            f"SELECT item_id FROM assignments WHERE profile_id = ? AND item_id IN ({_marks(ids)})", (p, *ids))]
        was["held"] += [r[0] for r in c.execute(
            f"SELECT item_id FROM held_back WHERE profile_id = ? AND item_id IN ({_marks(ids)})", (p, *ids))]
    return {k: sorted(set(v)) for k, v in was.items()}


def restore(
    c: sqlite3.Connection, profile_id: int, was: dict, *, item_ids: Iterable[int] = (),
    container_ids: Iterable[int] = (),
) -> None:
    """Undo a change: put this profile's rows for these videos and channels back to `was` (from `before`).
    Rows outside the videos and channels named are never touched, whatever `was` lists."""
    p = profile_id
    item_ids, container_ids = list(item_ids), list(container_ids)
    touched = set(int(x) for x in item_ids)
    for ids in _chunks(container_ids):
        touched |= {r[0] for r in c.execute(f"SELECT id FROM items WHERE container_id IN ({_marks(ids)})", ids)}
        c.execute(f"DELETE FROM assignments WHERE profile_id = ? AND container_id IN ({_marks(ids)})", (p, *ids))
    for ids in _chunks(touched):
        c.execute(f"DELETE FROM assignments WHERE profile_id = ? AND item_id IN ({_marks(ids)})", (p, *ids))
        c.execute(f"DELETE FROM held_back WHERE profile_id = ? AND item_id IN ({_marks(ids)})", (p, *ids))
    named = set(int(x) for x in container_ids)
    for ids in _chunks(x for x in was.get("containers", []) if x in named):
        c.execute(f"INSERT OR IGNORE INTO assignments (profile_id, container_id) "
                  f"SELECT ?, id FROM containers WHERE id IN ({_marks(ids)})", (p, *ids))
    for ids in _chunks(x for x in was.get("items", []) if x in touched):
        c.execute(f"INSERT OR IGNORE INTO assignments (profile_id, item_id) "
                  f"SELECT ?, id FROM items WHERE id IN ({_marks(ids)})", (p, *ids))
    for ids in _chunks(x for x in was.get("held", []) if x in touched):
        c.execute(f"INSERT OR IGNORE INTO held_back (profile_id, item_id) "
                  f"SELECT ?, id FROM items WHERE id IN ({_marks(ids)})", (p, *ids))
