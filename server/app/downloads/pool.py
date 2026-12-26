"""A shared pool of VPN exits as one more download route (ADR 0004, revision 2026-12-07).

The pool is an HTTP proxy that reads what it should do from the proxy username, and takes a report of how a job went
on a small API. Each download made over the pool is one job: everything in it, the PO token helper's requests
included, leaves by one exit and one address. After a download colors says whether YouTube took it ("fine") or
refused it ("refused"), so the pool rests that one address for YouTube and the others go on.

A search, a look at a link and a cookies check are not jobs. The pool allows one job start per address every so
often for YouTube, to space out downloads; as jobs, a handful of lookups used that up for every exit and the pool
then refused the next one. They ask for "rotate": the pool chooses an exit for each connection.

Username: <app>.job-<id>.for-youtube, or <app>.rotate.for-youtube  ·  password: the app's key  ·  API: <page>/api/v1
with the key as bearer token. The key is kept in the database (Settings › Download pool) and never sent back to the
page in full.
"""
from __future__ import annotations

import json
import re
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from dataclasses import dataclass

from ..db import Database

SITE = "youtube"
ROUTE = "pool"  # the route's name among colors' routes
STATUS_TTL_S = 30.0  # how long one answer from the pool about YouTube is trusted
NAME_RE = re.compile(r"^[a-z0-9_]{1,40}$")

# Settings keys. Env vars seed them on first start only; the Settings page is where they change.
KEYS = {"proxy": "pool_proxy", "api": "pool_api", "app": "pool_app", "key": "pool_key", "on": "pool_on"}
# Downloads at once (ADR 0048): each one over the pool is its own job, so each leaves by its own exit.
AT_ONCE, AT_ONCE_DEFAULT, AT_ONCE_MAX = "pool_at_once", 3, 12
ENV = {"proxy": "KIDTUBE_POOL_PROXY", "api": "KIDTUBE_POOL_API", "app": "KIDTUBE_POOL_APP", "key": "KIDTUBE_POOL_KEY"}


class PoolError(Exception):
    """The pool could not be reached, or said no. The message is for a parent to read; it never holds the key."""


class RouteTrouble(Exception):
    """A YouTube call over the pool failed at the pool itself, not at YouTube: the download goes back in the queue
    without using up a try, and the next one takes another route."""


def _hostport(text: str) -> str:
    """"http://10.0.0.5:3128", "10.0.0.5:3128" → "10.0.0.5:3128". Raises ValueError when it is not one."""
    t = text.strip()
    if "://" not in t:
        t = "http://" + t
    u = urllib.parse.urlsplit(t)
    if u.scheme != "http" or not u.hostname or not u.port or u.username or u.path not in ("", "/"):
        raise ValueError("an address like 192.168.1.10:3128")
    return f"{u.hostname}:{u.port}" if ":" not in u.hostname else f"[{u.hostname}]:{u.port}"


def _base(text: str) -> str:
    """"192.168.1.10:8480" or "http://192.168.1.10:8480/" → "http://192.168.1.10:8480"."""
    t = text.strip().rstrip("/")
    if "://" not in t:
        t = "http://" + t
    u = urllib.parse.urlsplit(t)
    if u.scheme not in ("http", "https") or not u.hostname or u.username or u.query:
        raise ValueError("an address like http://192.168.1.10:8480")
    return t


def new_job() -> str:
    """A job id the pool accepts: lower-case letters and digits (no hyphens, so not a plain UUID)."""
    return uuid.uuid4().hex[:16]


@dataclass
class Pool:
    proxy: str  # host:port of the pool's proxy
    api: str  # base address of its page and API
    app: str
    key: str

    def proxy_url(self, job: str | None = None) -> str:
        """The proxy address for one YouTube call. With a job, all of it leaves by one exit and one address (a
        download). Without one, the pool chooses an exit for each connection (a lookup): never an address resting
        for YouTube, and not counted in the pool's limits on job starts."""
        user = f"{self.app}.{'job-' + job if job else 'rotate'}.for-{SITE}"
        return f"http://{user}:{urllib.parse.quote(self.key, safe='')}@{self.proxy}"

    def _call(self, method: str, path: str, body: dict | None = None, timeout: float = 5.0) -> dict:
        data = json.dumps(body).encode() if body is not None else None
        req = urllib.request.Request(self.api + "/api/v1" + path, data=data, method=method,
                                     headers={"Authorization": f"Bearer {self.key}", "Accept": "application/json"})
        if data is not None:
            req.add_header("Content-Type", "application/json")
        # Straight to the pool, never through a proxy from the environment.
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        try:
            with opener.open(req, timeout=timeout) as r:
                return json.loads(r.read().decode("utf-8") or "{}")
        except urllib.error.HTTPError as exc:
            if exc.code == 401:
                raise PoolError("The pool did not accept the app's key.") from None
            try:
                said = json.loads(exc.read().decode("utf-8")).get("error", "")
            except Exception:
                said = ""
            raise PoolError(f"The pool answered {exc.code}{': ' + said if said else ''}.") from None
        except (urllib.error.URLError, OSError, ValueError) as exc:
            reason = getattr(exc, "reason", exc)
            raise PoolError(f"The pool could not be reached ({reason}).") from None

    def scrub(self, text: str) -> str:
        """Error text with the key taken out, in case a library quoted the proxy address."""
        for k in {self.key, urllib.parse.quote(self.key, safe="")}:
            if k:
                text = text.replace(k, "…")
        return text

    def status(self) -> dict:
        return self._call("GET", "/status")

    def report(self, job: str, result: str, reason: str = "") -> None:
        """How a download went. Best effort: a report that does not arrive only means the pool learns less."""
        try:
            self._call("POST", "/reports", {"job": job, "site": SITE, "result": result, "reason": reason[:300]})
        except PoolError:
            pass

    def job_exit(self, job: str) -> str:
        """The name of the exit the pool gave a job, for the Downloads page. "" when the pool does not know the job
        (it has made no connection yet) or does not answer."""
        try:
            return str(self._call("GET", f"/jobs/{job}", timeout=3.0).get("exit") or "")
        except PoolError:
            return ""

    def end(self, job: str) -> None:
        """A job that is over with nothing to report. Best effort: the pool ends idle jobs by itself."""
        try:
            self._call("POST", f"/jobs/{job}/end", {})
        except PoolError:
            pass


class PoolState:
    """The configured pool, if any, and what it last said about YouTube, for choosing routes without asking every
    time."""

    def __init__(self, pool: Pool | None = None):
        self.pool = pool
        self._lock = threading.Lock()  # several downloads ask at once (ADR 0048); one of them asks the pool
        self._asked = 0.0
        self._free = True
        self._next_free = 0.0
        self.wait_until = 0.0  # the pool's proxy said "nothing free" or could not be reached: skip it until then

    def set(self, pool: Pool | None) -> None:
        self.pool, self._asked, self.wait_until = pool, 0.0, 0.0

    def usable(self, now: float | None = None) -> bool:
        """Is it worth sending a YouTube call over the pool now?"""
        now = time.time() if now is None else now
        with self._lock:
            p = self.pool
            if not p or now < self.wait_until:
                return False
            if now - self._asked >= STATUS_TTL_S:
                self._asked = now
                try:
                    st = p.status()
                    yt = next((s for s in st.get("sites") or [] if s.get("site") == SITE), None)
                    if yt is None:  # no youtube site in the pool: judged by each exit's general health
                        yt = next((s for s in st.get("sites") or [] if s.get("site") == "general"), {"usable_now": 0})
                    self._free = int(yt.get("usable_now") or 0) > 0
                    self._next_free = _epoch(yt.get("next_free")) if not self._free else 0.0
                except PoolError:
                    self._free, self._next_free = False, now + 60
            if not self._free and self._next_free:
                self.wait_until = max(self.wait_until, self._next_free)
            return self._free

    def forget(self) -> None:
        """Ask the pool again next time instead of using what it said last (it has just rested an address)."""
        self._asked = 0.0

    def rest(self, seconds: float, now: float | None = None) -> None:
        """Leave the pool alone for a while (its proxy refused for want of a free exit, or is down)."""
        now = time.time() if now is None else now
        self.wait_until = max(self.wait_until, now + seconds)
        self._asked = 0.0


def _epoch(text: str | None) -> float:
    if not text:
        return 0.0
    from datetime import datetime
    try:
        return datetime.fromisoformat(text.replace("Z", "+00:00")).timestamp()
    except ValueError:
        return 0.0


# ---- settings -----------------------------------------------------------------------------------------------------

def seed_from_env(db: Database, environ: dict) -> None:
    """First start only: take the pool's settings from the container template if the page has never set them."""
    if db.get_setting(KEYS["proxy"]) is not None:
        return
    vals = {k: (environ.get(v) or "").strip() for k, v in ENV.items()}
    if not (vals["proxy"] and vals["api"] and vals["key"]):
        return
    try:
        save(db, vals["proxy"], vals["api"], vals["app"] or "colors", vals["key"])
    except ValueError:
        return


def save(db: Database, proxy: str, api: str, app: str, key: str | None) -> Pool:
    """Check the parts' form and store them; key None keeps the saved one. Raises ValueError with a parent's
    message."""
    try:
        hp = _hostport(proxy)
    except ValueError as exc:
        raise ValueError(f"The proxy address should be {exc}.") from None
    try:
        base = _base(api)
    except ValueError as exc:
        raise ValueError(f"The pool's page address should be {exc}.") from None
    app = app.strip()
    if not NAME_RE.match(app):
        raise ValueError("The app's name is lower-case letters, digits and _, as it was made in the pool.")
    k = (key or "").strip() or (db.get_setting(KEYS["key"]) or "")
    if not k:
        raise ValueError("Paste the app's key from the pool.")
    db.set_setting(KEYS["proxy"], hp)
    db.set_setting(KEYS["api"], base)
    db.set_setting(KEYS["app"], app)
    db.set_setting(KEYS["key"], k)
    if db.get_setting(KEYS["on"]) is None:
        db.set_setting(KEYS["on"], "1")
    return Pool(hp, base, app, k)


def at_once(db: Database) -> int:
    """Downloads at once, as a parent set it (Settings › Download pool). It only counts while the pool is in use."""
    try:
        n = int(db.get_setting(AT_ONCE) or AT_ONCE_DEFAULT)
    except ValueError:
        n = AT_ONCE_DEFAULT
    return max(1, min(AT_ONCE_MAX, n))


def load(db: Database) -> Pool | None:
    """The pool to use, or None when it is not set or switched off."""
    proxy, api, app, key = (db.get_setting(KEYS[k]) or "" for k in ("proxy", "api", "app", "key"))
    if not (proxy and api and app and key) or db.get_setting(KEYS["on"]) == "0":
        return None
    return Pool(proxy, api, app, key)


def describe(db: Database) -> dict:
    """For the page: everything but the key, of which only the last four characters."""
    key = db.get_setting(KEYS["key"]) or ""
    return {
        "configured": bool(key and db.get_setting(KEYS["proxy"])),
        "on": db.get_setting(KEYS["on"]) != "0",
        "proxy": db.get_setting(KEYS["proxy"]) or "",
        "api": db.get_setting(KEYS["api"]) or "",
        "app": db.get_setting(KEYS["app"]) or "colors",
        "key_last4": key[-4:] if len(key) >= 8 else ("····" if key else ""),
    }


def clear(db: Database) -> None:
    for k in KEYS.values():
        db.set_setting(k, "")
    db.set_setting(KEYS["on"], "0")
