"""Settings › YouTube sign-in: a spare account's cookies file, checked with YouTube before use (ADR 0004)."""
import time

from app.downloads.cookies import Refused, summarize

FUTURE = int(time.time()) + 400 * 86400


def cookies_txt(*rows: tuple[str, str, int]) -> bytes:
    lines = ["# Netscape HTTP Cookie File", ""]
    for domain, name, exp in rows:
        lines.append("\t".join([domain, "TRUE", "/", "TRUE", str(exp), name, "x" * 20]))
    return ("\n".join(lines) + "\n").encode()


GOOD = cookies_txt((".youtube.com", "SAPISID", FUTURE), (".youtube.com", "LOGIN_INFO", FUTURE + 99),
                   (".google.com", "SID", FUTURE + 5), (".example.com", "other", FUTURE))


def put(env, data: bytes):
    return env.client.put("/api/admin/youtube-cookies", content=data, headers={"Content-Type": "text/plain"})


def test_off_until_a_file_is_added(env):
    assert env.client.get("/api/admin/youtube-cookies").json() == {"state": "off"}


def test_a_good_file_is_checked_then_used_and_never_shown(env):
    r = put(env, GOOD)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["state"] == "in_use" and body["youtube_cookies"] == 3 and body["first_expiry"] == FUTURE
    assert body["check_ok"] is True and body["added"]
    assert env.fake.cookies_checked == [GOOD]
    assert (env.cfg.data_dir / "cookies.txt").read_bytes() == GOOD
    assert "SAPISID" not in env.client.get("/api/admin/youtube-cookies").text


def test_a_refused_file_changes_nothing(env):
    assert put(env, GOOD).status_code == 200
    env.fake.cookies_ok = False
    other = cookies_txt((".youtube.com", "SAPISID", FUTURE + 1))
    r = put(env, other)
    assert r.status_code == 400 and "didn't accept" in r.json()["detail"] and "Nothing was changed" in r.json()["detail"]
    assert (env.cfg.data_dir / "cookies.txt").read_bytes() == GOOD


def test_the_wrong_kind_of_file_is_refused_before_youtube_is_asked(env):
    for data, words in [
        (b'[{"name": "SID"}]', "isn't a cookies file"),
        (cookies_txt((".example.com", "a", FUTURE)), "No YouTube cookies"),
        (cookies_txt((".youtube.com", "SAPISID", 1000)), "expired"),
        (b"# Netscape HTTP Cookie File\n" + b"x" * 1_000_001, "over 1 MB"),
    ]:
        r = put(env, data)
        assert r.status_code in (400, 413) and words in r.json()["detail"], (words, r.text)
    assert env.fake.cookies_checked == []
    assert env.client.get("/api/admin/youtube-cookies").json() == {"state": "off"}


def test_httponly_lines_count_and_session_cookies_never_expire():
    s = summarize(b"# Netscape HTTP Cookie File\n#HttpOnly_.youtube.com\tTRUE\t/\tTRUE\t0\tSID\tv\n")
    assert s.youtube == 1 and s.first_expiry is None


def test_daily_check_stops_using_a_refused_file_and_takes_it_back(env):
    assert put(env, GOOD).status_code == 200
    env.fake.cookies_ok = False
    st = env.client.post("/api/admin/youtube-cookies/check").json()
    assert st["state"] == "not_accepted" and st["check_ok"] is False
    assert not (env.cfg.data_dir / "cookies.txt").exists()  # downloads go on without it
    assert env.client.get("/api/automation/v1/status", headers=_ha(env)).json()["youtube_cookies"] == "not_accepted"
    env.fake.cookies_ok = True
    st = env.client.post("/api/admin/youtube-cookies/check").json()
    assert st["state"] == "in_use" and (env.cfg.data_dir / "cookies.txt").read_bytes() == GOOD


def test_network_trouble_is_a_reason_not_a_crash(env):
    env.fake.cookies_ok = "error"
    r = put(env, GOOD)
    assert r.status_code == 400 and "didn't answer in time" in r.json()["detail"]


def test_remove_deletes_the_file(env):
    assert put(env, GOOD).status_code == 200
    assert env.client.delete("/api/admin/youtube-cookies").json() == {"state": "off"}
    assert not (env.cfg.data_dir / "cookies.txt").exists()


def test_signed_out_parents_cannot_touch_it(env):
    from fastapi.testclient import TestClient
    anon = TestClient(env.app)
    assert anon.get("/api/admin/youtube-cookies").status_code == 401
    assert anon.put("/api/admin/youtube-cookies", content=GOOD).status_code == 401
    assert anon.delete("/api/admin/youtube-cookies").status_code == 401


def _ha(env) -> dict:
    key = env.client.post("/api/admin/automation/key").json()["key"]
    return {"Authorization": f"Bearer {key}"}
