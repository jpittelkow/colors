"""Downloads have stalled: videos wait and nothing has come down for a day (ADR 0023, revised 2026-12-05).
From 2026-11-26 to 2026-12-05 that went unseen for nine days."""
from __future__ import annotations

import time

from fastapi.testclient import TestClient

from app.downloads import jobs, pacing, stall

HOUR = 3600
BOT = "ERROR: [youtube] abc: Sign in to confirm you’re not a bot. This helps protect our community."


def add(env, *vids):
    urls = [f"https://example.test/watch?v={v}" for v in vids]
    return env.client.post("/api/admin/add", json={"urls": urls, "approve": True}).json()["added"]


def age(env, hours):
    """Make every download look this much older, as if the clock had moved on."""
    s = hours * HOUR
    with env.db.conn() as c:
        c.execute("UPDATE jobs SET created_at = created_at - ?, queued_at = queued_at - ?, "
                  "started_at = started_at - ?, finished_at = finished_at - ?", (s, s, s, s))


def refuse(env):
    def download(url, on_progress=lambda p: None):
        raise RuntimeError(BOT)

    env.fake.download = download


def home_assistant(env) -> dict:
    ha = TestClient(env.app)
    ha.headers["Authorization"] = f"Bearer {env.client.post('/api/admin/automation/key').json()['key']}"
    return ha.get("/api/automation/v1/status").json()


def test_videos_waiting_for_a_day_with_nothing_finished_is_a_stall(env):
    add(env, "a", "b")
    now = time.time()
    assert stall.status(env.db, now)["stalled"] is False
    assert stall.status(env.db, now + 23 * HOUR)["stalled"] is False
    st = stall.status(env.db, now + 25 * HOUR)
    assert st["stalled"] is True and st["waiting"] == 2 and st["hours"] == 25.0
    assert abs(st["since"] - now) < 5  # since the videos went into the queue: nothing has ever finished
    assert stall.message(st) == "Nothing has downloaded for 25 hours. 2 videos are waiting."
    assert stall.STALLED_AFTER_S == 24 * HOUR


def test_the_page_and_home_assistant_are_told(env):
    add(env, "a")
    assert env.client.get("/api/admin/activity").json()["stalled"] is None
    ha = home_assistant(env)
    assert (ha["downloads_stalled"], ha["downloads_stalled_hours"], ha["downloads_stalled_message"]) == (False, None, "")
    assert ha["downloads_waiting"] == 1

    age(env, 72)
    banner = env.client.get("/api/admin/activity").json()["stalled"]
    assert banner["waiting"] == 1 and 71.9 < banner["hours"] < 72.1 and banner["reason"] == ""
    ha = home_assistant(env)
    assert ha["downloads_stalled"] is True and 71.9 < ha["downloads_stalled_hours"] < 72.1
    assert ha["downloads_stalled_message"] == "Nothing has downloaded for 3 days. 1 video is waiting."


def test_a_stall_says_when_youtube_is_the_reason(env):
    """The nine days: one break after another, each ending with the next refusal."""
    refuse(env)
    add(env, "a", "b", "c")
    env.run_jobs()
    t0 = time.time()
    for hours in (2, 6, 13, 20):  # each time a break ran out, the first video was refused again
        pacing.end_break(env.db)
        pacing.note_block(env.db, t0 + hours * HOUR)
    st = stall.status(env.db, t0 + 25 * HOUR)
    assert st["stalled"] is True and st["waiting"] == 3
    assert (st["reason"], st["breaks"]) == ("youtube", 5)
    assert st["break_until"] == t0 + 26 * HOUR  # the page offers "Resume now" until then
    assert stall.message(st) == "Nothing has downloaded for 25 hours. 3 videos are waiting. YouTube keeps refusing: 5 breaks in a row."

    # Ending the break does not end the stall. Only a download does.
    pacing.end_break(env.db)
    st = stall.status(env.db, t0 + 25 * HOUR)
    assert st["stalled"] is True and st["break_until"] is None and st["reason"] == "youtube"


def test_a_stall_for_another_reason_gives_the_last_error(env, monkeypatch):
    monkeypatch.setattr(jobs, "RETRY_DELAYS", (60, 300))
    env.fake.fail = True  # "boom": the video goes back in the queue to try again in a minute
    add(env, "a")
    env.run_jobs()
    st = stall.status(env.db, time.time() + 25 * HOUR)
    assert st["stalled"] is True and (st["reason"], st["breaks"], st["last_error"]) == ("", 0, "boom")
    assert stall.message(st).endswith("1 video is waiting. Last error: boom")
    with env.db.conn() as c:
        c.execute("UPDATE jobs SET error = ?", ("ERROR: " + "x" * 3000,))
    assert len(stall.message(stall.status(env.db, time.time() + 25 * HOUR))) <= 250  # fits a Home Assistant sensor


def test_an_empty_queue_is_not_a_stall(env):
    assert stall.status(env.db)["stalled"] is False  # a new server
    add(env, "a")
    env.run_jobs()
    age(env, 24 * 7)  # a quiet week: nothing was asked for
    st = stall.status(env.db)
    assert st["stalled"] is False and st["waiting"] == 0 and stall.message(st) == ""

    add(env, "b")  # the first video after a quiet week has only just started to wait
    assert stall.status(env.db)["stalled"] is False
    assert stall.status(env.db, time.time() + 25 * HOUR)["stalled"] is True


def test_a_parents_pause_is_not_a_stall(env):
    add(env, "a")
    age(env, 72)
    assert stall.status(env.db)["stalled"] is True
    env.client.put("/api/admin/settings", json={"downloads_paused": True})
    assert stall.status(env.db)["stalled"] is False
    assert env.client.get("/api/admin/activity").json()["stalled"] is None
    assert home_assistant(env)["downloads_stalled"] is False

    # Resumed: the day starts over, since nothing could download while paused.
    env.client.put("/api/admin/settings", json={"downloads_paused": False})
    assert stall.status(env.db)["stalled"] is False
    assert stall.status(env.db, time.time() + 25 * HOUR)["stalled"] is True


def test_a_full_library_is_not_a_stall(env):
    add(env, "a")
    age(env, 72)
    env.client.put("/api/admin/settings", json={"storage_cap_gb": 1})
    with env.db.conn() as c:  # a downloaded video that fills it: the size is what its download recorded
        big = c.execute("SELECT container_id FROM items WHERE external_id = 'a'").fetchone()[0]
        big = c.execute(
            "INSERT INTO items (source, external_id, container_id, title, url, status, file_path, file_bytes, added_at) "
            "VALUES ('local', 'big', ?, 'Big', 'https://example.test/watch?v=big', 'ready', 'big.mp4', ?, ?)",
            (big, int(1.1e9), time.time())).lastrowid
    assert jobs.storage_full(env.db, env.cfg.library_dir) is True
    assert stall.status(env.db)["stalled"] is False
    env.client.delete(f"/api/admin/items/{big}")

    # Room again: the day starts over here too.
    assert jobs.storage_full(env.db, env.cfg.library_dir) is False
    assert stall.status(env.db)["stalled"] is False
    assert stall.status(env.db, time.time() + 25 * HOUR)["stalled"] is True


def test_one_finished_download_ends_the_stall(env):
    refuse(env)
    real = type(env.fake).download.__get__(env.fake)
    add(env, "a", "b")
    env.run_jobs()
    age(env, 72)
    assert stall.status(env.db)["stalled"] is True

    pacing.end_break(env.db)  # "Resume now" on the banner
    env.fake.download = real
    assert jobs.run_one(env.db, env.fake, env.cfg.library_dir) is True  # one video comes down
    st = stall.status(env.db)
    assert st["stalled"] is False and st["waiting"] == 1 and st["since"] is None
    assert env.client.get("/api/admin/activity").json()["stalled"] is None
    assert home_assistant(env)["downloads_stalled_message"] == ""

    # And it stalls again when the rest then waits a day.
    assert stall.status(env.db, time.time() + 25 * HOUR)["stalled"] is True


def test_an_old_failure_put_back_waits_from_the_retry(env):
    env.fake.fail = True
    add(env, "a")
    env.run_jobs()  # failed
    age(env, 24 * 30)
    assert stall.status(env.db)["stalled"] is False  # failed is not waiting
    with env.db.conn() as c:
        job_id = c.execute("SELECT id FROM jobs").fetchone()[0]
    jobs.retry(env.db, job_id)
    st = stall.status(env.db)
    assert st["waiting"] == 1 and st["stalled"] is False  # it went into the queue now, not a month ago
    assert stall.status(env.db, time.time() + 25 * HOUR)["stalled"] is True
