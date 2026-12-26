"""Several downloads at once, one for each exit of the pool (ADR 0048)."""
from __future__ import annotations

import re
import threading
import time

import pytest

from app.api import downloads as downloads_api
from app.downloads import jobs, pacing, pool, ytdlp

from .test_download_pool import BOT, KEY, FakePool, fake_youtubedl

URL = "https://www.youtube.com/watch?v=v"


@pytest.fixture
def yt(monkeypatch, tmp_path):
    monkeypatch.setattr(ytdlp, "has_route", lambda address: True)
    y = ytdlp.YtDlp(tmp_path, routes="miami=172.31.204.1")
    p = FakePool()
    p.job_exit = lambda job: "west1"
    y.set_pool(p)
    return y, p


def fine(y):
    return lambda opts: {"requested_downloads": [{"filepath": str(y.library_dir / "v.mp4")}], "id": "v", "title": "V"}


def add(env, *vids):
    urls = [f"https://example.test/watch?v={v}" for v in vids]
    assert env.client.post("/api/admin/add", json={"urls": urls, "approve": True}).status_code == 200


# ---- the downloader: a download that only goes over the pool -------------------------------------------------------

def test_a_pool_download_is_its_own_job_whatever_route_is_in_use(yt, monkeypatch):
    y, p = yt
    y.address = "miami"
    seen = fake_youtubedl(monkeypatch, fine(y))
    said = []
    y.download(URL, said.append, route="pool")
    y.download(URL, route="pool")
    jobs_used = [re.search(r"colors\.job-([a-z0-9]+)\.for-youtube:", o["proxy"]).group(1) for o in seen]
    assert len(set(jobs_used)) == 2  # two downloads, two jobs: the pool gives each its own exit
    assert all("source_address" not in o for o in seen)
    assert [c[1:3] for c in p.calls if c[0] == "report"] == [(j, "fine") for j in jobs_used]
    assert y.address == "miami"  # the route in use for the other calls is left alone
    assert said[0]["route"] == "pool"  # its card can say where it leaves by


def test_a_download_over_a_house_route_says_which(yt, monkeypatch):
    y, p = yt
    fake_youtubedl(monkeypatch, fine(y))
    said = []
    y.download(URL, said.append)
    assert said[0]["route"] == "ipv4" and said[0]["exit"] == ""
    y.address = "miami"
    y.download(URL, said.append)
    assert said[-1]["route"] == "miami"


def test_the_pools_exit_is_asked_for_once_the_download_is_under_way(yt, monkeypatch):
    y, p = yt
    said = []

    def behave(opts):
        opts["progress_hooks"][0]({"status": "downloading", "downloaded_bytes": 5, "total_bytes": 10})
        return fine(y)(opts)

    fake_youtubedl(monkeypatch, behave)
    y.download(URL, said.append, route="pool")
    assert said[-1]["route"] == "pool" and said[-1]["exit"] == "west1"


def test_with_no_exit_free_a_pool_download_waits_and_never_takes_a_house_route(yt, monkeypatch):
    y, p = yt
    p.free = 0
    seen = fake_youtubedl(monkeypatch, fine(y))
    with pytest.raises(pool.RouteTrouble):
        y.download(URL, route="pool")
    assert seen == [] and y.address is None  # nothing was sent, and nothing moved


def test_a_refusal_on_one_exit_is_reported_and_rests_no_house_route(yt, monkeypatch):
    y, p = yt
    y.address = "miami"

    def refuse(opts):
        raise RuntimeError(BOT)

    fake_youtubedl(monkeypatch, refuse)
    with pytest.raises(RuntimeError):
        y.download(URL, route="pool")
    assert [c[2] for c in p.calls if c[0] == "report"] == ["refused"]
    assert y.refused_over_pool() is True  # the pool has other exits: no break
    assert y.address == "miami" and y.refused() == {}


def test_a_break_only_when_the_pool_has_nothing_and_every_house_route_rests(yt):
    y, p = yt
    p.free, p.next_free = 0, "2099-01-01T00:00:00+00:00"
    assert y.refused_over_pool() is True  # the house's own routes are still welcome
    for name in ("ipv4", "ipv6", "miami"):
        y._refused[name] = time.time()
    assert y.refused_over_pool() is False  # nowhere left: now it is a break


def test_pool_trouble_on_a_pool_download_leaves_the_route_in_use_alone(yt, monkeypatch):
    y, p = yt
    y.address = "miami"

    def busy(opts):
        raise RuntimeError(f"Unable to connect to proxy {opts['proxy']}: Tunnel connection failed: 503")

    fake_youtubedl(monkeypatch, busy)
    with pytest.raises(pool.RouteTrouble) as got:
        y.download(URL, route="pool")
    assert KEY not in str(got.value)
    assert y.address == "miami" and not y.pool.usable()  # the pool is left alone a while; the route stays


# ---- the queue ------------------------------------------------------------------------------------------------------

def test_two_downloads_ending_at_the_same_moment_never_take_the_same_video(env):
    add(env, *"abcdefgh")
    real, lock, urls = env.fake.download, threading.Lock(), []

    def download(url, on_progress=lambda p: None):
        with lock:
            urls.append(url)
        time.sleep(0.02)
        return real(url, on_progress)

    env.fake.download = download
    errors = []

    def line():
        try:
            while jobs.run_one(env.db, env.fake, env.cfg.library_dir):
                pass
        except Exception as exc:  # pragma: no cover - the assertion below reports it
            errors.append(exc)

    threads = [threading.Thread(target=line) for _ in range(4)]
    for t in threads:
        t.start()
    for t in threads:
        t.join(30)
    assert not errors
    assert sorted(urls) == sorted(set(urls)) and len(urls) == 8  # each video once
    with env.db.conn() as c:
        assert [tuple(r) for r in c.execute("SELECT state, count(*) FROM jobs GROUP BY state")] == [("done", 8)]


def test_a_refusal_over_the_pool_puts_the_video_back_and_the_queue_goes_on(env):
    add(env, "a")
    left = {"go": True}

    def download(url, on_progress=lambda p: None, route=None):
        assert route == "pool"
        raise RuntimeError(BOT)

    env.fake.download = download
    env.fake.refused_over_pool = lambda: left["go"]
    env.fake.switch_address = lambda: pytest.fail("the route in use is not this download's to move")
    assert jobs.run_one(env.db, env.fake, env.cfg.library_dir, "pool")
    with env.db.conn() as c:
        assert tuple(c.execute("SELECT state, attempts, retry_at FROM jobs").fetchone()) == ("queued", 0, None)
    assert not pacing.blocked_until(env.db)  # one address refused: not a break
    left["go"] = False
    assert jobs.run_one(env.db, env.fake, env.cfg.library_dir, "pool")
    assert pacing.blocked_until(env.db)  # nothing left anywhere: now the whole queue takes a break


def test_a_pool_download_that_works_does_not_turn_the_routes(env):
    add(env, "a")
    real = env.fake.download
    env.fake.download = lambda url, on_progress=lambda p: None, route=None: real(url, on_progress)
    env.fake.next_route = lambda: pytest.fail("the turns belong to the line that uses the house's routes")
    assert jobs.run_one(env.db, env.fake, env.cfg.library_dir, "pool")
    with env.db.conn() as c:
        assert c.execute("SELECT state FROM jobs").fetchone()[0] == "done"


def test_a_running_downloads_card_gets_its_route_and_exit(env):
    add(env, "a")
    real, seen = env.fake.download, []

    def download(url, on_progress=lambda p: None, route=None):
        on_progress({"phase": "Downloading", "fraction": 0.4, "route": "pool", "exit": "west1"})
        seen.extend(downloads_api.live(env.db))
        return real(url, on_progress)

    env.fake.download = download
    assert jobs.run_one(env.db, env.fake, env.cfg.library_dir, "pool")
    assert (seen[0]["route"], seen[0]["exit"], seen[0]["percent"]) == ("pool", "west1", 40.0)


# ---- how many at once -----------------------------------------------------------------------------------------------

def test_more_than_one_only_while_a_pool_is_in_use(env, yt):
    y, p = yt
    assert jobs.at_once(env.db, env.fake) == 1  # no pool: one at a time, as ever
    assert jobs.at_once(env.db, y) == 3  # the number it starts at
    env.db.set_setting(pool.AT_ONCE, "5")
    assert jobs.at_once(env.db, y) == 5
    env.db.set_setting(pool.AT_ONCE, "99")
    assert jobs.at_once(env.db, y) == pool.AT_ONCE_MAX
    y.set_pool(None)
    assert jobs.at_once(env.db, y) == 1  # the pool switched off or removed


def test_the_number_is_set_on_the_download_pool_page(env):
    got = env.client.get("/api/admin/download-pool").json()
    assert (got["at_once"], got["at_once_max"], got["downloading_now"]) == (3, 12, 0)
    r = env.client.post("/api/admin/download-pool/at-once", json={"at_once": 5})
    assert r.status_code == 200 and r.json()["at_once"] == 5
    assert env.db.get_setting(pool.AT_ONCE) == "5"
    for bad in (0, 13):
        assert env.client.post("/api/admin/download-pool/at-once", json={"at_once": bad}).status_code == 422
    assert env.client.get("/api/admin/download-pool").json()["at_once"] == 5


def test_the_downloads_page_is_told_how_many_and_when_the_pool_holds_some_up(env, monkeypatch):
    got = env.client.get("/api/admin/downloads/active").json()
    assert got["at_once"] == 1 and got["pool_wait"] is None
    monkeypatch.setattr(jobs, "waiting_for_pool", lambda: 2)
    assert env.client.get("/api/admin/downloads/active").json()["pool_wait"] == {"until": None}


class LinesDownloader:
    """A downloader with a pool, for the worker: it notes which line (route) took each video."""

    def __init__(self, fake):
        self.fake, self.routes, self.lock = fake, [], threading.Lock()
        self.pool = pool.PoolState(FakePool())
        self.together = self.most = 0

    def download(self, url, on_progress=lambda p: None, route=None):
        with self.lock:
            self.routes.append(route)
            self.together += 1
            self.most = max(self.most, self.together)
        try:
            time.sleep(0.05)
            return self.fake.download(url, on_progress)
        finally:
            with self.lock:
                self.together -= 1


def wait_for(check, seconds=15.0):
    end = time.time() + seconds
    while time.time() < end:
        if check():
            return True
        time.sleep(0.05)
    return False


def test_the_worker_runs_as_many_lines_as_set_and_only_the_first_uses_the_house_routes(env, monkeypatch):
    monkeypatch.setattr(jobs, "STAGGER_S", 0.0)
    add(env, *"abcdefghijkl")
    d = LinesDownloader(env.fake)
    w = jobs.Worker(env.db, d, env.cfg.library_dir, delay_s=0.0)
    w.start()
    try:
        def done():
            with env.db.conn() as c:
                return c.execute("SELECT count(*) FROM jobs WHERE state = 'done'").fetchone()[0] == 12
        assert wait_for(done)
    finally:
        w.stop()
        w.join(5)
    assert len(d.routes) == 12 and set(d.routes) == {None, "pool"}
    assert 2 <= d.most <= 3  # several at once, never more than the number set


def test_with_the_number_at_one_the_worker_is_as_it_always_was(env, monkeypatch):
    monkeypatch.setattr(jobs, "STAGGER_S", 0.0)
    env.db.set_setting(pool.AT_ONCE, "1")
    add(env, *"abcd")
    d = LinesDownloader(env.fake)
    w = jobs.Worker(env.db, d, env.cfg.library_dir, delay_s=0.0)
    w.start()
    try:
        def done():
            with env.db.conn() as c:
                return c.execute("SELECT count(*) FROM jobs WHERE state = 'done'").fetchone()[0] == 4
        assert wait_for(done)
    finally:
        w.stop()
        w.join(5)
    assert d.routes == [None] * 4 and d.most == 1


def test_a_line_stands_by_while_the_pool_has_no_exit_free(env, monkeypatch):
    monkeypatch.setattr(jobs, "STAGGER_S", 0.0)
    env.db.set_setting(pool.AT_ONCE, "2")
    d = LinesDownloader(env.fake)
    d.pool.pool.free = 0
    w = jobs.Worker(env.db, d, env.cfg.library_dir, delay_s=0.0)
    w.start()
    try:
        assert wait_for(lambda: jobs.waiting_for_pool() == 1)
    finally:
        w.stop()
        w.join(5)
        for line in w._lines.values():
            line.join(5)
    assert jobs.waiting_for_pool() == 0  # a line that ends no longer counts as waiting
