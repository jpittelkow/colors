"""Which videos the model may put in "Picked for you" (ADR 0034, revision 2026-12-07).

The newest 150 only, as it was, left out every older video of a boy's favourite channels once the library grew.
"""
from __future__ import annotations

import random
import time

from app.ai import picks

A = "/api/admin"
DAY = 86400


def _profile(env, name="Sam") -> int:
    return env.client.post(f"{A}/profiles", json={"name": name}).json()["id"]


def _channel(c, title: str, n: int, *, age_days: float, profile: int) -> list[int]:
    """A channel of n approved, ready videos, added `age_days` ago (newest first by id), given to the profile."""
    cid = c.execute("INSERT INTO containers (source, kind, external_id, title, added_at) VALUES ('local', 'channel', ?, ?, 0)",
                    (title.lower().replace(" ", "-"), title)).lastrowid
    c.execute("INSERT INTO assignments (profile_id, container_id) VALUES (?, ?)", (profile, cid))
    added = time.time() - age_days * DAY
    return [c.execute("INSERT INTO items (container_id, external_id, title, duration_s, status, approval, added_at) "
                      "VALUES (?, ?, ?, 300, 'ready', 'approved', ?)", (cid, f"{title}-{k}", f"{title} {k}", added - k)).lastrowid
            for k in range(n)]


def _played(c, profile: int, item: int, times: int = 1, days_ago: float = 1):
    for _ in range(times):
        c.execute("INSERT INTO events (ts, profile_id, item_id, type) VALUES (?, ?, ?, 'started')",
                  (time.time() - days_ago * DAY, profile, item))


def _ids(cand) -> list[int]:
    return [r["id"] for r in cand.items]


def test_a_small_library_is_offered_whole_newest_first(env):
    sam = _profile(env)
    with env.db.conn() as c:
        new = _channel(c, "New Things", 30, age_days=1, profile=sam)
        old = _channel(c, "Trains", 40, age_days=400, profile=sam)
        cand = picks.candidates(c, sam, random.Random(1))
    assert _ids(cand) == new + old  # all 70, in the order they were before this change


def test_a_big_library_still_offers_his_channels_old_videos(env):
    sam, alex = _profile(env, "Sam"), _profile(env, "Alex")
    with env.db.conn() as c:
        trains = _channel(c, "Trains", 120, age_days=500, profile=sam)  # old, and what he plays
        songs = _channel(c, "Songs", 60, age_days=400, profile=sam)  # old, played a little
        new = _channel(c, "New Things", 300, age_days=1, profile=sam)  # 300 newer than any of them
        for v in trains[:10]:
            _played(c, sam, v, days_ago=3)
            c.execute("INSERT INTO watch_state (profile_id, item_id, watched, updated_at) VALUES (?, ?, 1, ?)", (sam, v, time.time()))
        _played(c, sam, trains[0], times=4)  # a favourite: four more plays
        _played(c, sam, songs[0], times=2)
        _played(c, sam, trains[50], days_ago=200)  # long ago: does not count as lately
        c.execute("INSERT INTO held_back (profile_id, item_id) VALUES (?, ?)", (sam, trains[1]))  # this one is not his
        _played(c, sam, trains[1], times=6)
        _played(c, alex, songs[5], times=9)  # his brother's plays say nothing about him

        cand = picks.candidates(c, sam, random.Random(7))
        visible = {r["id"] for r in picks.pipeline.visible_items(c, sam, limit=5000, skip=picks.TIME_STEPS)}
    got = _ids(cand)
    assert len(got) == picks.MAX_CANDIDATES and len(set(got)) == len(got)
    assert set(got) <= visible and trains[1] not in got  # never more than he may see
    assert trains[0] in got and songs[0] in got  # what he plays again and again
    unwatched_trains = set(trains[10:]) - {trains[1]}
    assert len(unwatched_trains & set(got)) >= 40  # his favourite channel, old as it is
    assert len(set(songs) & set(got)) >= 5  # his second channel gets its share too
    assert set(new[:30]) <= set(got)  # and the newest are still there
    # 10 + 4 + the 6 of the video held back since: they still say how much he likes the channel. Not the old one.
    assert cand.channels[0] == ("Trains", 20) and cand.channels[1][0] == "Songs"
    assert cand.plays[trains[0]] == 5 and songs[5] not in cand.plays and trains[50] not in cand.plays

    # A new sample each build: over a few builds, most of his channel gets its turn.
    with env.db.conn() as c:
        seen = set()
        for seed in range(6):
            seen |= set(_ids(picks.candidates(c, sam, random.Random(seed))))
    assert len(unwatched_trains & seen) > len(unwatched_trains & set(got)) + 20


def test_without_recent_plays_his_channels_come_from_what_he_watched(env):
    sam = _profile(env)
    with env.db.conn() as c:
        trains = _channel(c, "Trains", 100, age_days=500, profile=sam)
        _channel(c, "New Things", 300, age_days=1, profile=sam)
        for v in trains[:3]:
            c.execute("INSERT INTO watch_state (profile_id, item_id, watched, updated_at) VALUES (?, ?, 1, 0)", (sam, v))
        cand = picks.candidates(c, sam, random.Random(3))
    assert cand.channels == [("Trains", 3)]
    assert len(set(trains[3:]) & set(_ids(cand))) >= 40


def test_the_model_is_told_his_channels_and_his_favourites(env, monkeypatch):
    sam = _profile(env)
    env.client.patch(f"{A}/profiles/{sam}", json={"picks_on": True})
    with env.db.conn() as c:
        trains = _channel(c, "Trains", 200, age_days=500, profile=sam)
        _played(c, sam, trains[0], times=3)
    sent = {}

    def chat(db, purpose, system, user, max_tokens=None):
        sent["user"] = user
        return {"order": [trains[0], 999999]}

    monkeypatch.setattr(picks.openrouter, "chat", chat)
    assert picks.build(env.db, sam, "Child A") == 1  # the unknown id is dropped, as before
    assert "Channels played most: Trains (3 plays)" in sent["user"]
    assert f"{trains[0]} | Trains 0 | Trains | 5 min | played 3 times lately" in sent["user"]
    assert "Sam" not in sent["user"]
