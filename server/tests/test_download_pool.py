"""A shared pool of VPN exits as one more download route (ADR 0004, revision 2026-12-07)."""
from __future__ import annotations

import re
import sys
import types

import pytest

from app.downloads import pool, ytdlp

BOT = "ERROR: [youtube] abc: Sign in to confirm you’re not a bot. This helps protect our community."
KEY = "made-up-app-key-0123456789abcdef"


class FakePool(pool.Pool):
    """A pool that records what colors tells it and answers status from a dict."""

    def __init__(self, free: int = 3, next_free: str | None = None):
        super().__init__("10.0.0.5:3128", "http://10.0.0.5:8480", "colors", KEY)
        self.calls: list[tuple] = []
        self.free, self.next_free = free, next_free

    def status(self) -> dict:
        self.calls.append(("status",))
        yt = {"site": "youtube", "usable_now": self.free}
        if self.next_free:
            yt["next_free"] = self.next_free
        return {"exits_in_service": 3, "jobs_now": 0, "sites": [{"site": "general", "usable_now": 3}, yt]}

    def report(self, job, result, reason=""):
        self.calls.append(("report", job, result, reason))

    def end(self, job):
        self.calls.append(("end", job))


@pytest.fixture
def yt(monkeypatch, tmp_path):
    monkeypatch.setattr(ytdlp, "has_route", lambda address: True)
    y = ytdlp.YtDlp(tmp_path, routes="miami=172.31.204.1")
    p = FakePool()
    y.set_pool(p)
    return y, p


def fake_youtubedl(monkeypatch, behave):
    """yt_dlp.YoutubeDL that records its options and runs behave(opts) for extract_info."""
    seen: list[dict] = []

    class YDL:
        def __init__(self, opts):
            self.opts = opts
            seen.append(opts)

        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

        def extract_info(self, url, download=False):
            return behave(self.opts)

    mod = types.ModuleType("yt_dlp")
    mod.YoutubeDL = YDL
    mod.utils = types.ModuleType("yt_dlp.utils")
    mod.utils.DownloadError = type("DownloadError", (Exception,), {})
    monkeypatch.setitem(sys.modules, "yt_dlp", mod)
    monkeypatch.setitem(sys.modules, "yt_dlp.utils", mod.utils)
    return seen


def test_the_proxy_address_carries_the_app_a_job_and_youtube():
    p = pool.Pool("10.0.0.5:3128", "http://10.0.0.5:8480", "colors", "k/y+z")
    job = pool.new_job()
    assert re.fullmatch(r"[a-z0-9]{16}", job)  # the pool refuses hyphens in a job id
    assert p.proxy_url(job) == f"http://colors.job-{job}.for-youtube:k%2Fy%2Bz@10.0.0.5:3128"
    assert p.proxy_url() == "http://colors.rotate.for-youtube:k%2Fy%2Bz@10.0.0.5:3128"  # a lookup: no job
    assert p.scrub("could not reach http://colors.job-x:k%2Fy%2Bz@10.0.0.5:3128 (k/y+z)") == \
        "could not reach http://colors.job-x:…@10.0.0.5:3128 (…)"


def test_the_pool_takes_its_turn_after_the_other_routes(yt):
    y, _ = yt
    assert list(y.routes) == ["ipv4", "ipv6", "miami", "pool"]
    y.address = "miami"
    assert y.next_route() == "pool"
    assert y.next_route() == "ipv4"
    y.set_pool(None)
    assert "pool" not in y.routes


def test_a_download_over_the_pool_is_one_job_and_says_fine(yt, monkeypatch):
    y, p = yt
    y.address = "pool"
    seen = fake_youtubedl(monkeypatch, lambda opts: {"requested_downloads": [{"filepath": str(y.library_dir / "v.mp4")}],
                                                      "id": "v", "title": "V"})
    y.download("https://www.youtube.com/watch?v=v")
    proxy = seen[0]["proxy"]
    job = re.search(r"colors\.job-([a-z0-9]+)\.for-youtube:", proxy).group(1)
    assert "source_address" not in seen[0]
    assert ("report", job, "fine", "") in p.calls


def test_a_lookup_over_the_pool_is_not_a_job(yt, monkeypatch):
    """2026-12-08: a parent could add four videos, then "the download pool has no exit free". The pool lets an
    address start one YouTube job every two minutes; every add was two jobs (the video, its channel's picture), so
    nine exits were used up and the pool refused the next. Lookups ask for "rotate", which that limit leaves alone."""
    y, p = yt
    y.address = "pool"
    seen = fake_youtubedl(monkeypatch, lambda opts: {"id": "v", "title": "V", "entries": []})
    y.search("trains")
    y.look("https://www.youtube.com/watch?v=v", limit=1)
    y.channel_avatar("UCabc")
    y.check_cookies(y.library_dir / "cookies.txt")
    assert len(seen) == 4
    for opts in seen:
        assert opts["proxy"] == f"http://colors.rotate.for-youtube:{KEY}@10.0.0.5:3128"
        assert "source_address" not in opts
    assert [c for c in p.calls if c[0] != "status"] == []  # no job, so nothing to end or report


def test_a_lookup_the_pool_cannot_take_says_so_without_the_key(yt, monkeypatch):
    y, p = yt
    for name in ("ipv4", "ipv6", "miami"):
        y._refused[name] = ytdlp.time.time()
    y.address = "pool"

    def busy(opts):
        raise RuntimeError(f"Unable to connect to proxy {opts['proxy']}: Tunnel connection failed: 503")

    fake_youtubedl(monkeypatch, busy)
    with pytest.raises(pool.RouteTrouble) as got:
        y.look("https://www.youtube.com/watch?v=v", limit=1)
    assert KEY not in str(got.value) and y.address == "pool"


def test_a_refusal_over_the_pool_is_reported_and_does_not_rest_the_whole_pool(yt, monkeypatch):
    y, p = yt
    y.address = "pool"

    def refuse(opts):
        raise RuntimeError(BOT)

    fake_youtubedl(monkeypatch, refuse)
    with pytest.raises(RuntimeError):
        y.download("https://www.youtube.com/watch?v=v")
    assert [c[2] for c in p.calls if c[0] == "report"] == ["refused"]
    assert y.switch_address() == "ipv4"  # the queue moves on, as for any refused route
    assert "pool" not in y._refused  # but the pool rested only that one address itself
    y.address = "miami"
    assert y.next_route() == "pool"  # so its turn comes round again


def test_a_refused_pool_with_exits_free_is_kept_when_every_other_route_rests(yt):
    """The pool rests only the address YouTube refused; with the other routes resting it is no reason for a break."""
    y, p = yt
    for name in ("ipv4", "ipv6", "miami"):
        y.address = name
        y.switch_address()
    assert y.address == "pool"
    assert y.switch_address() == "pool"  # refused over the pool: another of its exits takes the next job
    assert p.calls.count(("status",)) >= 1
    p.free, p.next_free = 0, "2099-01-01T00:00:00Z"
    y.pool.forget()
    assert y.switch_address() is None  # nothing free anywhere: now it is a break


def test_a_pool_with_nothing_free_for_youtube_is_skipped(yt, monkeypatch):
    y, p = yt
    p.free, p.next_free = 0, "2099-01-01T00:00:00Z"
    y.address = "miami"
    assert y.next_route() == "ipv4"
    y.address = "pool"
    seen = fake_youtubedl(monkeypatch, lambda opts: {"entries": []})
    y.search("trains")
    assert "proxy" not in seen[0] and y.address == "ipv4"  # it took the next route instead


def test_trouble_at_the_pool_is_not_the_videos_fault_and_never_shows_the_key(yt, monkeypatch):
    y, p = yt
    y.address = "pool"

    def down(opts):
        raise RuntimeError(f"Unable to connect to proxy {opts['proxy']}: Tunnel connection failed: 503")

    fake_youtubedl(monkeypatch, down)
    with pytest.raises(pool.RouteTrouble) as got:
        y.download("https://www.youtube.com/watch?v=v")
    assert KEY not in str(got.value) and y.address == "ipv4"
    assert not y.pool.usable()  # left alone for a while
    assert any(c[0] == "end" for c in p.calls)


def test_one_failed_exit_keeps_the_pool_and_rests_nothing(yt, monkeypatch):
    """offramp answers 502 when one connection's exit failed: the pool is fine and the next job may get another exit."""
    y, p = yt
    y.address = "pool"

    def bad_gateway(opts):
        raise RuntimeError("Unable to connect to proxy: Tunnel connection failed: 502 Bad Gateway")

    fake_youtubedl(monkeypatch, bad_gateway)
    with pytest.raises(pool.RouteTrouble):
        y.download("https://www.youtube.com/watch?v=v")
    assert y.address == "pool" and y.pool.usable()


def test_a_refused_home_address_is_never_the_fallback(yt, monkeypatch):
    """2026-12-06: a 502 sent colors to the system's own address, which YouTube had refused an hour before; that
    refusal then called a break with the pool's exits free. With every other route resting, it waits for the pool."""
    y, p = yt
    for name in ("ipv4", "ipv6", "miami"):
        y._refused[name] = ytdlp.time.time()
    y.address = "pool"

    def busy(opts):
        raise RuntimeError("Unable to connect to proxy: Tunnel connection failed: 503 Service Unavailable")

    seen = fake_youtubedl(monkeypatch, busy)
    with pytest.raises(pool.RouteTrouble):
        y.download("https://www.youtube.com/watch?v=v")
    assert y.address == "pool"  # not None, the system's own (refused) address
    with pytest.raises(pool.RouteTrouble):  # while the pool rests, a call waits instead of going out unproxied
        y.download("https://www.youtube.com/watch?v=v")
    assert all("proxy" in o for o in seen)


def test_a_refusal_off_the_pool_goes_back_to_a_pool_free_again_soon(yt):
    y, p = yt
    for name in ("ipv6", "miami"):
        y._refused[name] = ytdlp.time.time()
    y.pool.rest(60)  # a moment ago the pool's proxy had nothing free
    y.address = "ipv4"
    assert y.switch_address() == "pool"  # not a break: the pool is free again within minutes


def test_the_queue_puts_a_pool_trouble_back_without_using_a_try(env):
    def download(url, on_progress=lambda p: None):
        raise pool.RouteTrouble("The download pool could not take it (503)")

    env.fake.download = download
    env.client.post("/api/admin/add", json={"urls": ["https://example.test/watch?v=a"], "approve": True})
    from app.downloads import jobs
    assert jobs.run_one(env.db, env.fake, env.cfg.library_dir)  # once: the worker waits its usual gap after it
    with env.db.conn() as c:
        assert tuple(c.execute("SELECT state, attempts FROM jobs").fetchone()) == ("queued", 0)


# ---- Settings › Download pool ---------------------------------------------------------------------------------------

def test_the_key_is_checked_saved_and_never_sent_back(env, monkeypatch):
    monkeypatch.setattr(pool.Pool, "status", lambda self: {"exits_in_service": 9, "jobs_now": 0,
                                                           "sites": [{"site": "youtube", "usable_now": 9}]})
    body = {"proxy": "10.0.0.5:3128", "api": "10.0.0.5:8480", "app": "colors", "key": KEY}
    r = env.client.put("/api/admin/download-pool", json=body)
    assert r.status_code == 200, r.text
    got = r.json()
    assert got["configured"] and got["on"] and got["key_last4"] == KEY[-4:]
    assert KEY not in r.text and KEY not in env.client.get("/api/admin/download-pool").text
    assert got["proxy"] == "10.0.0.5:3128" and got["api"] == "http://10.0.0.5:8480"
    assert env.client.post("/api/admin/download-pool/check").json()["youtube_free"] == 9

    # Changing the address keeps the key when none is pasted.
    r = env.client.put("/api/admin/download-pool", json={**body, "proxy": "10.0.0.6:3128", "key": ""})
    assert r.json()["key_last4"] == KEY[-4:] and pool.load(env.db).key == KEY

    assert env.client.post("/api/admin/download-pool/on", json={"on": False}).json()["on"] is False
    assert pool.load(env.db) is None
    assert env.client.delete("/api/admin/download-pool").json()["configured"] is False
    assert env.db.get_setting("pool_key") == ""


def test_a_key_the_pool_refuses_changes_nothing(env, monkeypatch):
    def refuse(self):
        raise pool.PoolError("The pool did not accept the app's key.")

    monkeypatch.setattr(pool.Pool, "status", refuse)
    r = env.client.put("/api/admin/download-pool", json={"proxy": "10.0.0.5:3128", "api": "10.0.0.5:8480", "key": KEY})
    assert r.status_code == 422 and "Nothing was changed" in r.json()["detail"]
    assert not env.client.get("/api/admin/download-pool").json()["configured"]


def test_bad_addresses_and_names_are_refused_in_plain_words(env, monkeypatch):
    monkeypatch.setattr(pool.Pool, "status", lambda self: {"sites": []})
    for body, words in [({"proxy": "socks5://10.0.0.5:1080", "api": "10.0.0.5:8480", "key": KEY}, "proxy address"),
                        ({"proxy": "10.0.0.5:3128", "api": "10.0.0.5:8480", "app": "Colors-App", "key": KEY}, "app's name"),
                        ({"proxy": "10.0.0.5:3128", "api": "10.0.0.5:8480"}, "key")]:
        r = env.client.put("/api/admin/download-pool", json=body)
        assert r.status_code == 422 and words in r.json()["detail"], (body, r.text)


def test_the_template_seeds_the_pool_on_first_start_only(env):
    environ = {"KIDTUBE_POOL_PROXY": "10.0.0.5:3128", "KIDTUBE_POOL_API": "http://10.0.0.5:8480", "KIDTUBE_POOL_KEY": KEY}
    pool.seed_from_env(env.db, environ)
    assert pool.load(env.db).app == "colors"
    pool.clear(env.db)
    pool.seed_from_env(env.db, environ)  # cleared on the page: the template does not bring it back
    assert pool.load(env.db) is None
