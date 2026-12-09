"""YouTube's "Sign in to confirm you're not a bot" pauses the whole queue instead of failing every video
(2026-11-24: 377 downloads failed in two hours that way)."""
from __future__ import annotations

import time

from app.downloads import jobs, pacing, ytdlp

BOT = "ERROR: [youtube] abc: Sign in to confirm you’re not a bot. This helps protect our community."


def add(env, *vids):
    urls = [f"https://example.test/watch?v={v}" for v in vids]
    return env.client.post("/api/admin/add", json={"urls": urls, "approve": True}).json()["added"]


def jobs_of(env):
    with env.db.conn() as c:
        return [tuple(r) for r in c.execute("SELECT state, attempts FROM jobs ORDER BY id")]


def test_a_bot_check_pauses_the_queue_without_using_up_tries(env):
    real = env.fake.download
    calls = []

    def download(url, on_progress=lambda p: None):
        calls.append(url)
        raise RuntimeError(BOT)

    env.fake.download = download
    add(env, "a", "b", "c")
    env.run_jobs()
    assert len(calls) == 1  # the first answer stops the queue: the others are not even tried
    assert jobs_of(env) == [("queued", 0), ("queued", 0), ("queued", 0)]
    until = pacing.blocked_until(env.db)
    assert 3500 < until - time.time() <= 3600
    assert jobs.retry_failed(env.db, max_attempts=jobs.AUTO_ATTEMPTS) == 0  # the 6-hourly retry waits too
    assert env.client.get("/api/admin/activity").json()["youtube_break"]["until"] == until

    pacing.end_break(env.db)  # a parent says go on (or the hour is over)
    env.fake.download = real
    env.run_jobs()
    assert [s for s, _ in jobs_of(env)] == ["done", "done", "done"]
    assert env.db.get_setting(pacing.COUNT) == "0"  # it worked: the streak is over


def test_blocks_in_a_row_take_longer_breaks(env):
    now = 1_000_000.0
    first = pacing.note_block(env.db, now) - now
    pacing.end_break(env.db)
    second = pacing.note_block(env.db, now + 7200) - (now + 7200)
    pacing.end_break(env.db)
    third = pacing.note_block(env.db, now + 4 * 86400) - (now + 4 * 86400)  # days later: a fresh start
    assert (first, second, third) == (3600, 3 * 3600, 3600)


def test_other_errors_still_fail_as_before(env):
    env.fake.fail = True  # "boom"
    add(env, "a")
    env.run_jobs()
    assert jobs_of(env) == [("failed", 1)] and pacing.blocked_until(env.db) == 0


def test_a_refused_address_moves_to_the_other_one_before_any_break(env, monkeypatch, tmp_path):
    """2026-12-05: the home IPv4 address was refused for nine days while another route worked."""
    monkeypatch.setattr(ytdlp, "has_route", lambda address: True)
    yt = ytdlp.YtDlp(tmp_path)
    env.fake.switch_address = yt.switch_address
    real, calls = env.fake.download, []

    def download(url, on_progress=lambda p: None):
        calls.append(yt.address)
        if yt.address != "ipv6":
            raise RuntimeError(BOT)
        return real(url, on_progress)

    env.fake.download = download
    add(env, "a", "b")
    env.run_jobs()
    assert calls == [None, "ipv6", "ipv6"]  # refused once, then the same video and the next over IPv6
    assert jobs_of(env) == [("done", 1), ("done", 1)] and pacing.blocked_until(env.db) == 0
    assert env.db.get_setting(pacing.ADDRESS) == "ipv6"  # kept for the next start
    assert yt._opts()["source_address"] == "::"


def test_both_addresses_refused_is_a_break(env, monkeypatch, tmp_path):
    monkeypatch.setattr(ytdlp, "has_route", lambda address: True)
    yt = ytdlp.YtDlp(tmp_path)
    env.fake.switch_address = yt.switch_address
    calls = []

    def download(url, on_progress=lambda p: None):
        calls.append(yt.address)
        raise RuntimeError(BOT)

    env.fake.download = download
    add(env, "a")
    env.run_jobs()
    assert calls == [None, "ipv6"]  # each tried once, no going back and forth
    assert jobs_of(env) == [("queued", 0)] and pacing.blocked_until(env.db) > time.time()
    # A refused route rests: after the first break it is still left alone, hours later it gets another go.
    assert yt.switch_address(time.time() + 3600) is None
    assert yt.switch_address(time.time() + ytdlp.REST_S + 60) == "ipv4"


def test_downloads_take_turns_over_the_routes_and_skip_a_refused_one(env, monkeypatch, tmp_path):
    """2026-12-05: about 50 videos in 78 minutes over one VPN address and YouTube refused that one too."""
    monkeypatch.setattr(ytdlp, "has_route", lambda address: True)
    yt = ytdlp.YtDlp(tmp_path, routes="miami=172.31.204.1")
    env.fake.switch_address, env.fake.next_route = yt.switch_address, yt.next_route
    real, calls = env.fake.download, []

    def download(url, on_progress=lambda p: None):
        calls.append(yt.address)
        if yt.address == "ipv6":
            raise RuntimeError(BOT)
        return real(url, on_progress)

    env.fake.download = download
    add(env, "a", "b", "c", "d")
    env.run_jobs()
    # a over the home line; b refused over IPv6, so again over the tunnel; then turns, without IPv6.
    assert calls == [None, "ipv6", "miami", "ipv4", "miami"]
    assert [s for s, _ in jobs_of(env)] == ["done"] * 4 and pacing.blocked_until(env.db) == 0
    assert env.db.get_setting(pacing.ADDRESS) == "ipv4"  # where the next download starts, also after a restart
    yt.use_address("miami")
    assert yt._opts()["source_address"] == "172.31.204.1"


def test_a_restart_goes_on_resting_the_routes_youtube_refused(env, monkeypatch, tmp_path):
    """2026-12-08: a deploy restarted colors 40 minutes after YouTube refused the home line and IPv6. The rests were
    only in memory, so the next downloads went out over both again and both were refused again."""
    monkeypatch.setattr(ytdlp, "has_route", lambda address: True)
    yt = ytdlp.YtDlp(tmp_path, routes="miami=172.31.204.1")
    env.fake.switch_address, env.fake.next_route, env.fake.refused = yt.switch_address, yt.next_route, yt.refused
    real, calls = env.fake.download, []

    def download(url, on_progress=lambda p: None):
        calls.append(yt.address)
        if yt.address != "miami":
            raise RuntimeError(BOT)
        return real(url, on_progress)

    env.fake.download = download
    add(env, "a")
    env.run_jobs()
    assert calls == [None, "ipv6", "miami"]

    after = ytdlp.YtDlp(tmp_path, routes="miami=172.31.204.1")  # the restart: nothing in memory
    pacing.resume(env.db, after)
    assert after.address == "miami" and set(after.refused()) == {"ipv4", "ipv6"}
    assert after.next_route() == "miami"  # the turns stay off the two that rest
    assert after.next_route(time.time() + ytdlp.REST_S + 60) == "ipv4"  # hours later they get another go


def test_the_server_reads_them_when_it_starts(env, monkeypatch):
    from app.main import create_app

    monkeypatch.setattr(ytdlp, "has_route", lambda address: True)
    env.db.set_setting(pacing.REFUSED, '{"ipv4": %s}' % time.time())
    env.db.set_setting(pacing.ADDRESS, "ipv6")
    yt = create_app(env.cfg).state.downloader  # no stand-in: the downloader the server itself makes
    assert yt.address == "ipv6" and set(yt.refused()) == {"ipv4"}


def test_what_was_kept_about_refused_routes_is_read_with_care(env, monkeypatch, tmp_path):
    monkeypatch.setattr(ytdlp, "has_route", lambda address: True)
    now = time.time()
    for kept in ("", "not json", "[1, 2]", '{"ipv4": "yesterday"}', '{"ipv4": %s}' % (now - ytdlp.REST_S - 5)):
        env.db.set_setting(pacing.REFUSED, kept)
        yt = ytdlp.YtDlp(tmp_path)
        pacing.resume(env.db, yt)
        assert yt.refused() == {}, kept  # nothing usable, or a rest that is over
    env.db.set_setting(pacing.REFUSED, '{"ipv6": %s}' % (now + 9e9))  # the clock was put back since
    yt = ytdlp.YtDlp(tmp_path)
    pacing.resume(env.db, yt)
    assert yt.next_route() is None  # IPv6 rests, from now
    assert yt.next_route(time.time() + ytdlp.REST_S + 60) == "ipv6"  # and for six hours, not for ever


def test_one_route_means_no_turns(env, monkeypatch, tmp_path):
    monkeypatch.setattr(ytdlp, "has_route", lambda address: address == "0.0.0.0")
    yt = ytdlp.YtDlp(tmp_path, routes="sweden=172.31.203.1")  # a tunnel that is down
    assert yt.next_route() is None and "source_address" not in yt._opts()
    assert yt.switch_address() is None  # refused, and nowhere else to go: a break, as before


def test_an_address_this_machine_does_not_have_is_never_used(monkeypatch, tmp_path):
    monkeypatch.setattr(ytdlp, "has_route", lambda address: address == "0.0.0.0")
    yt = ytdlp.YtDlp(tmp_path)
    assert yt.switch_address() is None and yt.address is None  # no IPv6 here: a break, as before
    yt.use_address("ipv6")
    assert yt.address is None and "source_address" not in yt._opts()
    yt.use_address("ipv4")
    assert yt._opts()["source_address"] == "0.0.0.0"
    yt.use_address("nonsense")
    assert yt.address is None


def test_routes_from_the_environment(monkeypatch):
    assert ytdlp.parse_routes(" miami=172.31.204.1, 10.0.0.9 ,junk, x=not-an-address,") == {
        "miami": "172.31.204.1", "10.0.0.9": "10.0.0.9"}
    assert ytdlp.parse_routes(None) == {}
    assert ytdlp.has_route("203.0.113.7") is False  # not an address of this machine: nothing can leave from it
    from app.config import Config

    monkeypatch.setenv("KIDTUBE_ROUTES", "miami=172.31.204.1")
    assert Config.from_env().routes == "miami=172.31.204.1"


def test_the_wait_between_downloads_varies():
    waits = {pacing.gap() for _ in range(50)}
    assert len(waits) > 1 and all(pacing.BETWEEN_S[0] <= w <= pacing.BETWEEN_S[1] for w in waits)


def test_the_wait_between_downloads_is_a_setting(env):
    assert env.client.get("/api/admin/settings").json()["download_wait_s"] == pacing.WAIT_DEFAULT_S
    assert env.client.put("/api/admin/settings", json={"download_wait_s": 30}).json()["download_wait_s"] == 30
    waits = {pacing.gap(env.db) for _ in range(50)}
    assert len(waits) > 1 and all(20 <= w <= 40 for w in waits)
    env.client.put("/api/admin/settings", json={"download_wait_s": 0})
    assert pacing.gap(env.db) == 0
    assert env.client.put("/api/admin/settings", json={"download_wait_s": -1}).status_code == 422
    assert env.client.put("/api/admin/settings", json={"download_wait_s": 3601}).status_code == 422
