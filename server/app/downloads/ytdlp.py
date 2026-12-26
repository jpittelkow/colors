"""yt-dlp as a library: search, look at a URL, download one video (ADR 0004, ADR 0005).

Everything that touches the network is in this file so tests can swap it for a fake.
"""
from __future__ import annotations

import ipaddress
import socket
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable

from . import pacing, pool

# H.264 + AAC in MP4, at most 1080p, so the TVs play the file directly (ADR 0005).
FORMAT = (
    "bv*[vcodec^=avc1][height<=1080]+ba[acodec^=mp4a]/"
    "b[vcodec^=avc1][height<=1080]/"
    "bv*[height<=1080]+ba/b[height<=1080]/b"
)
# <Channel> [<channel id>]/<upload date> - <title> [<video id>].mp4
OUT_TEMPLATE = (
    "%(channel,uploader|Unknown)s [%(channel_id,uploader_id|na)s]/"
    "%(upload_date>%Y-%m-%d|0000-00-00)s - %(title).100B [%(id)s].%(ext)s"
)

# YouTube refuses an address, not a machine ("Sign in to confirm you're not a bot"), so downloads can leave from more
# than one. A route is a name and the local address to send from. "0.0.0.0" and "::" mean any IPv4 / IPv6 address
# of this machine: yt-dlp picks IPv4 by itself wherever both exist, so the one to use is named. More routes come
# from KIDTUBE_ROUTES (ADR 0004, revision 2026-12-05): local addresses whose traffic the host sends somewhere else,
# such as through a VPN tunnel.
ROUTES = {"ipv4": "0.0.0.0", "ipv6": "::"}
_PROBE = {False: "8.8.8.8", True: "2001:4860:4860::8888"}  # by "is it IPv6"
POOL_WAIT_S = 5 * 60  # a pool that is free again within this long is waited for rather than a break called
REST_S = 6 * 3600  # a route YouTube refused is left alone this long; all of them resting means a real break


def parse_routes(text: str | None) -> dict[str, str]:
    """KIDTUBE_ROUTES: "miami=172.31.204.1, sweden=172.31.203.1" (a name is optional). Entries that are not an
    address are left out."""
    out: dict[str, str] = {}
    for part in (text or "").split(","):
        name, _, address = part.strip().rpartition("=")
        address = address.strip()
        try:
            ipaddress.ip_address(address)
        except ValueError:
            continue
        out[name.strip() or address] = address
    return out


def has_route(address: str) -> bool:
    """Can this machine reach the internet when it sends from this address? A UDP "connect" only asks the system
    for a route; nothing is sent. False too for an address this machine does not have, or a tunnel that is down."""
    v6 = ":" in address
    try:
        with socket.socket(socket.AF_INET6 if v6 else socket.AF_INET, socket.SOCK_DGRAM) as s:
            if address not in ROUTES.values():
                s.bind((address, 0))
            s.connect((_PROBE[v6], 53))
        return True
    except OSError:
        return False


@dataclass
class VideoInfo:
    external_id: str
    url: str
    title: str
    duration_s: float = 0
    upload_date: str = ""
    description: str = ""
    thumb_url: str = ""
    channel_id: str = ""
    channel_title: str = ""
    is_short: bool = False
    is_live: bool = False


@dataclass
class Listing:
    """What a URL turned out to be: one video, or a list (playlist or channel)."""

    kind: str  # 'video' | 'list'
    title: str = ""
    videos: list[VideoInfo] = field(default_factory=list)
    channel_id: str = ""
    channel_url: str = ""
    avatar_url: str = ""
    description: str = ""
    is_channel: bool = False


@dataclass
class Downloaded:
    info: VideoInfo
    file_path: Path
    thumb_path: Path | None


def _thumb(e: dict) -> str:
    if e.get("thumbnail"):
        return e["thumbnail"]
    thumbs = e.get("thumbnails") or []
    return thumbs[-1].get("url", "") if thumbs else ""


def _date(e: dict) -> str:
    d = e.get("upload_date") or ""
    return f"{d[:4]}-{d[4:6]}-{d[6:8]}" if len(d) == 8 else ""


def _video(e: dict) -> VideoInfo:
    vid = e.get("id") or ""
    url = e.get("webpage_url") or e.get("url") or f"https://www.youtube.com/watch?v={vid}"
    return VideoInfo(
        external_id=vid,
        url=url,
        title=e.get("title") or vid,
        duration_s=float(e.get("duration") or 0),
        upload_date=_date(e),
        description=(e.get("description") or "")[:5000],
        thumb_url=_thumb(e),
        channel_id=e.get("channel_id") or e.get("uploader_id") or "",
        channel_title=e.get("channel") or e.get("uploader") or "",
        is_short="/shorts/" in url,
        is_live=(e.get("live_status") or "") in ("is_live", "is_upcoming", "was_live", "post_live"),
    )


def _avatar(res: dict) -> str:
    """A channel's round picture from its thumbnails (yt-dlp names it 'avatar_uncropped')."""
    thumbs = res.get("thumbnails") or []
    for t in thumbs:
        if "avatar" in (t.get("id") or ""):
            return t.get("url", "")
    square = [t for t in thumbs if t.get("width") and t.get("width") == t.get("height")]
    return (square[-1] if square else {}).get("url", "")


class YtDlp:
    def __init__(self, library_dir: Path, cookies_file: Path | None = None, ffmpeg_dir: str | None = None,
                 pot_url: str | None = None, routes: str | None = None):
        self.library_dir = library_dir
        self.cookies_file = cookies_file
        self.ffmpeg_dir = ffmpeg_dir  # only needed when ffmpeg is not on the PATH
        self.pot_url = pot_url  # the bgutil PO token helper, e.g. http://192.168.1.10:4416
        self.routes = {**ROUTES, **parse_routes(routes)}  # name -> the local address to send from
        self.address: str | None = None  # the route for every YouTube call; None lets the system choose (IPv4)
        self._refused: dict[str, float] = {}  # when YouTube last refused each route
        self.pool = pool.PoolState()  # a shared pool of VPN exits, when one is set up (Settings › Download pool)

    def set_pool(self, p: pool.Pool | None) -> None:
        """Add the pool as a route, change it, or take it away. It takes its turn after the others."""
        self.pool.set(p)
        if p:
            self.routes[pool.ROUTE] = pool.ROUTE
        else:
            self.routes.pop(pool.ROUTE, None)
            if self.address == pool.ROUTE:
                self.address = None

    def _has(self, name: str) -> bool:
        """Can this route be used now? For the pool: is one of its exits free for YouTube."""
        if name == pool.ROUTE:
            return self.pool.usable()
        return has_route(self.routes[name])

    def use_address(self, name: str | None) -> None:
        """At startup: go on with the route used last, if this machine still has it."""
        self.address = name if name in self.routes and self._has(name) else None

    def refused(self, now: float | None = None) -> dict[str, float]:
        """The routes YouTube refused that are still resting, with when it refused each: what a restart must keep."""
        now = time.time() if now is None else now
        return {name: at for name, at in self._refused.items() if now - at < REST_S}

    def use_refused(self, refused: dict, now: float | None = None) -> None:
        """At startup: go on resting the routes YouTube refused before the restart."""
        now = time.time() if now is None else now
        for name, at in refused.items():
            if isinstance(at, (int, float)) and now - at < REST_S:
                self._refused[str(name)] = min(float(at), now)  # a time ahead of the clock rests from now

    def _next(self, now: float) -> str | None:
        """The next route after the one in use that this machine has and YouTube has not refused lately."""
        names = list(self.routes)
        at = names.index(self.address if self.address in self.routes else "ipv4")
        for name in names[at + 1:] + names[:at]:
            if now - self._refused.get(name, 0) >= REST_S and self._has(name):
                return name
        return None

    def switch_address(self, now: float | None = None) -> str | None:
        """YouTube refused the route in use. Move to the next one that is not resting. Returns the new one, or None
        when there is nowhere left to go."""
        now = time.time() if now is None else now
        if self.address != pool.ROUTE:  # the pool rests the one address YouTube refused; its other exits go on
            self._refused[self.address or "ipv4"] = now  # left alone, the system (and yt-dlp) use IPv4
        moved = self._next(now)
        if not moved and self.pool.pool:
            # Every other route is resting, but the pool rests only the one address YouTube refused: if it has an exit
            # free, or will have within a few minutes, go (back) to it rather than call a break.
            self.pool.forget()
            if self.pool.usable(now) or self.pool.wait_until - now <= POOL_WAIT_S:
                moved = pool.ROUTE
        if moved:
            self.address = moved
        return moved

    def _over_the_pool(self) -> bool:
        """Does this YouTube call go over the pool? When the pool is the route in use but has nothing free, the call
        takes the next route instead."""
        if self.address != pool.ROUTE:
            return False
        if self.pool.pool and self.pool.usable():
            return True
        moved = self._next(time.time())
        if not moved:  # every other route is one YouTube refused lately: wait for the pool, never send over those
            raise pool.RouteTrouble("The download pool has no exit free just now, and the other routes are resting")
        self.address = moved
        return False

    def refused_over_pool(self, now: float | None = None) -> bool:
        """YouTube refused a download that only ever goes over the pool (ADR 0048). The pool rests that one address
        and moves the exit; the route in use for the other calls is left as it is. Is there anywhere left to go: an
        exit free now or within a few minutes, or a route of the house's own that is not resting? False means a
        break for the whole queue."""
        now = time.time() if now is None else now
        self.pool.forget()
        if self.pool.pool and (self.pool.usable(now) or self.pool.wait_until - now <= POOL_WAIT_S):
            return True
        return any(name != pool.ROUTE and now - self._refused.get(name, 0) >= REST_S and self._has(name)
                   for name in self.routes)

    def _pool_trouble(self, exc: Exception, move: bool = True) -> pool.RouteTrouble | None:
        """A call over the pool failed at the pool's proxy (nothing free, the job's exit went away, a wrong key):
        not this video's fault. Leave the pool alone for a while and take the next route. `move` False: the call
        was a download that only goes over the pool, so the route in use for the other calls stays."""
        text = self._scrub(str(exc))
        if "proxy" not in text.lower():
            return None
        if "502" in text:
            # The pool's answer for one connection whose exit (or the site) failed: the pool itself is fine, and the
            # next job may well get another exit. Stay on it.
            return pool.RouteTrouble(f"The download pool's exit failed for this call ({text[:200]})")
        self.pool.rest(15 * 60 if "407" in text else 60)
        if not move:
            return pool.RouteTrouble(f"The download pool could not take it ({text[:200]})")
        # The next route YouTube has not refused lately; with none, stay on the pool and wait for it. Never fall back
        # to the system's own address when YouTube has just refused it: that is what turned one hiccup into a break.
        self.address = self._next(time.time()) or pool.ROUTE
        return pool.RouteTrouble(f"The download pool could not take it ({text[:200]})")

    def _scrub(self, text: str) -> str:
        return self.pool.pool.scrub(text) if self.pool.pool else text

    def _failed(self, over: bool, exc: Exception, move: bool = True) -> Exception | None:
        """What to raise instead of exc for a call over the pool: RouteTrouble, or the same error without the key in
        its text. None: raise exc as it is."""
        if not over:
            return None
        trouble = self._pool_trouble(exc, move)
        if trouble:
            return trouble
        text, clean = str(exc), self._scrub(str(exc))
        if clean == text:
            return None
        try:
            return type(exc)(clean)
        except Exception:
            return RuntimeError(clean)

    def _lookup(self, run: Callable[[dict], object], **extra):
        """One YouTube call that is not a download: a search, a look at a link, a cookies check. `run` gets the
        yt-dlp options. Over the pool it is not a job. The pool lets each address start a job for YouTube only every
        so often, which is right for downloads; as jobs, four adds in a row (a look at the video and one for its
        channel's picture each) used up nine exits and the pool refused the fifth (2026-12-08)."""
        over = self._over_the_pool()
        try:
            return run(self._opts(over, **extra))
        except Exception as exc:
            other = self._failed(over, exc)
            if other is not None:
                raise other from None
            raise

    def next_route(self, now: float | None = None) -> str | None:
        """A download worked: the next one leaves by the next route, so no single address carries the whole queue.
        Returns the route now in use. With one route nothing changes."""
        moved = self._next(time.time() if now is None else now)
        if moved:
            self.address = moved
        return self.address

    def _opts(self, over: bool = False, job: str | None = None, **extra) -> dict:
        """yt-dlp's options for one call. `over`: it goes over the pool, as the job named or, without one, by
        whichever exit the pool chooses for each connection."""
        # YouTube needs a JavaScript runtime to solve its player challenges; without one many videos
        # come back as "not available". deno is yt-dlp's default; node is what dev machines usually have.
        opts = {"quiet": True, "no_warnings": True, "noprogress": True, "js_runtimes": {"deno": {}, "node": {}}}
        if self.cookies_file and self.cookies_file.exists():
            opts["cookiefile"] = str(self.cookies_file)
        if self.ffmpeg_dir:
            opts["ffmpeg_location"] = self.ffmpeg_dir
        if over and self.pool.pool:
            # Over the pool. A download is one job: one exit for every request of the call. The PO token plugin
            # hands the helper this same proxy address, so the helper's requests leave by the same exit too.
            opts["proxy"] = self.pool.pool.proxy_url(job)
        else:
            source = self.routes.get(self.address or "")
            if source and source != pool.ROUTE and has_route(source):  # a route that went away: the system's choice
                opts["source_address"] = source
        if self.pot_url:
            # The bgutil plugin (installed with the server) asks this helper for the proof-of-origin tokens YouTube
            # now wants. Without them a busy address gets "Sign in to confirm you're not a bot".
            opts["extractor_args"] = {"youtubepot-bgutilhttp": {"base_url": [self.pot_url]}}
        opts.update(extra)
        return opts

    def check_cookies(self, path: Path) -> bool:
        """Does YouTube treat this cookies file as signed in? Reads one item of the subscriptions feed, which YouTube
        only shows to a signed-in account (a spare account with no subscriptions just returns an empty feed).
        Raises on network trouble; returns False when YouTube asks to sign in."""
        import yt_dlp
        from yt_dlp.utils import DownloadError

        def check(opts: dict) -> bool:
            with yt_dlp.YoutubeDL(opts) as ydl:
                try:
                    ydl.extract_info("https://www.youtube.com/feed/subscriptions", download=False)
                except DownloadError as exc:
                    msg = str(exc).lower()
                    if "login" in msg or "sign in" in msg or "cookies" in msg:
                        return False
                    raise
            return True

        return self._lookup(check, extract_flat=True, playlistend=1, cookiefile=str(path), socket_timeout=10,
                            retries=1, extractor_retries=1)

    def search(self, query: str, count: int = 15) -> list[VideoInfo]:
        import yt_dlp

        def run(opts: dict) -> dict:
            with yt_dlp.YoutubeDL(opts) as ydl:
                return ydl.extract_info(f"ytsearch{count}:{query}", download=False)

        res = self._lookup(run, extract_flat=True)
        return [_video(e) for e in (res.get("entries") or []) if e]

    def look(self, url: str, limit: int = 200) -> Listing:
        import yt_dlp

        def run(opts: dict) -> dict:
            with yt_dlp.YoutubeDL(opts) as ydl:
                return ydl.extract_info(url, download=False)

        res = self._lookup(run, extract_flat="in_playlist", playlistend=limit)
        if res.get("_type") in ("playlist", "multi_video"):
            videos = []
            for e in res.get("entries") or []:
                if not e:
                    continue
                if e.get("_type") == "playlist":  # a channel's tabs: flatten one level
                    videos += [_video(x) for x in (e.get("entries") or []) if x]
                else:
                    v = _video(e)
                    v.channel_id = v.channel_id or res.get("channel_id") or ""
                    v.channel_title = v.channel_title or res.get("channel") or res.get("uploader") or ""
                    videos.append(v)
            cid = res.get("channel_id") or ""
            is_channel = bool(cid) and (
                res.get("id") == cid or any(k in url for k in ("/@", "/channel/", "/c/", "/user/"))
            )
            return Listing(
                "list", res.get("channel") if is_channel and res.get("channel") else (res.get("title") or ""),
                videos[:limit], channel_id=cid, channel_url=res.get("channel_url") or "", avatar_url=_avatar(res),
                description=(res.get("description") or "")[:2000], is_channel=is_channel,
            )
        return Listing("video", res.get("title") or "", [_video(res)])

    def download(self, url: str, on_progress: Callable[[object], None] = lambda p: None,
                 route: str | None = None) -> Downloaded:
        """Download one video. `on_progress` gets a dict per update: phase, fraction, downloaded, total, speed,
        eta, and once known the route it leaves by (and the pool's exit). If it raises, the download stops and the
        exception reaches the caller (that is how Stop works).

        `route` "pool": this download goes over the pool whatever route is in use for the other calls, as one of
        several at once (ADR 0048). It never falls back to another route: with no exit free it raises RouteTrouble."""
        import yt_dlp

        only_pool = route == pool.ROUTE
        if only_pool:
            if not (self.pool.pool and self.pool.usable()):
                raise pool.RouteTrouble("The download pool has no exit free just now")
            job = pool.new_job()
        else:
            job = pool.new_job() if self._over_the_pool() else None
        via = {"route": pool.ROUTE if job else (self.address or "ipv4"), "exit": ""}
        asked = {"n": 0, "at": 0.0}

        def where() -> dict:
            """The route for the page. The pool knows a job's exit once the job has made a connection, so it is
            asked when the download is under way: a few times at most, a few seconds apart."""
            if job and not via["exit"] and asked["n"] < 3 and time.time() - asked["at"] >= 5 and self.pool.pool:
                asked["n"], asked["at"] = asked["n"] + 1, time.time()
                via["exit"] = self.pool.pool.job_exit(job)
            return via

        def hook(d: dict) -> None:
            info = d.get("info_dict") or {}
            sound_only = (info.get("vcodec") or "") == "none"
            if d.get("status") == "downloading":
                total = d.get("total_bytes") or d.get("total_bytes_estimate") or 0
                done = d.get("downloaded_bytes") or 0
                on_progress({
                    **where(),
                    "phase": "Downloading sound" if sound_only else "Downloading",
                    "fraction": min(0.99, done / total) if total else None,
                    "downloaded": int(done), "total": int(total),
                    "speed": float(d.get("speed") or 0), "eta": d.get("eta"),
                })
            elif d.get("status") == "finished":
                on_progress({"phase": "Downloaded the sound" if sound_only else "Downloaded the picture",
                             "fraction": None})

        def pp_hook(d: dict) -> None:
            if d.get("status") == "started":
                name = d.get("postprocessor") or ""
                on_progress({"phase": "Joining picture and sound" if name == "Merger" else "Finishing", "fraction": None})

        on_progress({"phase": "Getting ready", "fraction": None, **via})
        opts = self._opts(
            bool(job), job,
            format=FORMAT,
            merge_output_format="mp4",
            outtmpl=str(self.library_dir / OUT_TEMPLATE),
            windowsfilenames=True,
            noplaylist=True,
            writethumbnail=True,
            writeinfojson=True,
            writesubtitles=True,
            subtitleslangs=["en"],
            postprocessors=[{"key": "FFmpegThumbnailsConvertor", "format": "jpg"}],
            progress_hooks=[hook],
            postprocessor_hooks=[pp_hook],
        )
        try:
            with yt_dlp.YoutubeDL(opts) as ydl:
                res = ydl.extract_info(url, download=True)
        except Exception as exc:
            if job and self.pool.pool:
                # Tell the pool how it went, so it rests that one address for YouTube (and the job ends).
                if pacing.is_block(exc):
                    self.pool.pool.report(job, "refused", self._scrub(str(exc))[:300])
                else:
                    self.pool.pool.end(job)
            other = self._failed(bool(job), exc, move=not only_pool)
            if other is not None:
                raise other from None
            raise
        if job and self.pool.pool:
            self.pool.pool.report(job, "fine")
        file_path = Path(res["requested_downloads"][0]["filepath"])
        thumb = file_path.with_suffix(".jpg")
        return Downloaded(_video(res), file_path, thumb if thumb.exists() else None)

    def segments(self, video_id: str, categories: list[str]) -> list[dict]:
        """SponsorBlock segments to skip (ADR 0024). Empty when there are none or the service can't be reached."""
        import json
        import urllib.parse
        import urllib.request

        if not categories:
            return []
        q = urllib.parse.urlencode({"videoID": video_id, "categories": json.dumps(categories)})
        try:
            with urllib.request.urlopen(f"https://sponsor.ajay.app/api/skipSegments?{q}", timeout=10) as r:
                data = json.loads(r.read().decode("utf-8"))
        except Exception:  # 404 means "none"; anything else: download without skips
            return []
        out = []
        for s in data:
            start, end = (s.get("segment") or [0, 0])[:2]
            if end > start and s.get("actionType", "skip") == "skip":
                out.append({"start_s": float(start), "end_s": float(end), "category": s.get("category", "sponsor")})
        return out

    def channel_avatar(self, channel_id: str) -> tuple[str, str]:
        """(title, picture address) for one channel (ADR 0030)."""
        listing = self.look(f"https://www.youtube.com/channel/{channel_id}", limit=1)
        return listing.title, listing.avatar_url

    def fetch_image(self, url: str, max_bytes: int) -> bytes:
        """Download one picture from YouTube's image hosts. Refuses anything else or anything too big."""
        import urllib.parse
        import urllib.request

        def check(u: str) -> None:
            parts = urllib.parse.urlparse(u)
            host = parts.hostname or ""
            if parts.scheme != "https" or not host.endswith((".ggpht.com", ".ytimg.com", ".googleusercontent.com")):
                raise ValueError(f"Not a YouTube picture: {host}")

        class Redirects(urllib.request.HTTPRedirectHandler):
            def redirect_request(self, req, fp, code, msg, headers, newurl):
                check(newurl)  # every hop stays on YouTube's picture hosts
                return super().redirect_request(req, fp, code, msg, headers, newurl)

        check(url)
        opener = urllib.request.build_opener(Redirects)
        req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
        with opener.open(req, timeout=15) as r:
            if not (r.headers.get("Content-Type") or "").startswith("image/"):
                raise ValueError("Not a picture.")
            data = r.read(max_bytes + 1)
        if len(data) > max_bytes:
            raise ValueError("Picture too big.")
        return data

    @staticmethod
    def versions() -> dict:
        """The yt-dlp in this image and the newest on PyPI (ADR 0032: report only)."""
        import json
        import urllib.request

        from yt_dlp.version import __version__ as have

        with urllib.request.urlopen("https://pypi.org/pypi/yt-dlp/json", timeout=15) as r:
            newest = json.loads(r.read().decode("utf-8"))["info"]["version"]
        from .ytdlp_update import normal

        return {"have": normal(have), "newest": normal(newest)}
