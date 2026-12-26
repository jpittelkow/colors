"""The download queue: rows in `jobs`, and the worker that runs them: one download at a time (ADR 0004), or
several at once when a download pool is in use, one for each of its exits (ADR 0048).

After a download: blocked words are checked again against the full description (ADR 0009), SponsorBlock
segments are fetched (ADR 0024), and English subtitles are recorded if yt-dlp found any.
"""
from __future__ import annotations

import glob
import json
import logging
import threading
import time
from pathlib import Path

from ..curation import blocklist
from ..db import Database
from . import pacing, pool, progress, stall
from .ytdlp import VideoInfo

log = logging.getLogger("kidtube.jobs")

DEFAULT_SKIP = ["sponsor", "selfpromo", "interaction"]


def skip_categories(db: Database) -> list[str]:
    raw = db.get_setting("skip_categories")
    if raw is None:
        return list(DEFAULT_SKIP)
    try:
        return [c for c in json.loads(raw) if isinstance(c, str)]
    except json.JSONDecodeError:
        return []


def channel_url(external_id: str, url: str = "") -> str:
    """A channel's address. Channels that came in with a single video or an import were saved without one, and
    subscribing to them then sent an empty address (a 422 the parent saw as "Check the values you entered")."""
    if url:
        return url
    return f"https://www.youtube.com/channel/{external_id}" if external_id.startswith("UC") else ""


def ensure_channel(c, v: VideoInfo, *, url: str = "", avatar: str = "", now: float | None = None) -> int:
    now = time.time() if now is None else now
    key = v.channel_id or f"unknown:{v.channel_title or 'Unknown'}"
    url = channel_url(key, url)
    c.execute(
        "INSERT INTO containers (source, kind, external_id, title, url, thumb_url, added_at) "
        "VALUES ('local', 'channel', ?, ?, ?, ?, ?) ON CONFLICT (source, external_id) DO UPDATE SET "
        "url = CASE WHEN excluded.url <> '' THEN excluded.url ELSE containers.url END, "
        "thumb_url = CASE WHEN excluded.thumb_url <> '' THEN excluded.thumb_url ELSE containers.thumb_url END",
        (key, v.channel_title or "Unknown", url, avatar, now),
    )
    return c.execute("SELECT id FROM containers WHERE source = 'local' AND external_id = ?", (key,)).fetchone()["id"]


def add_video(
    db: Database, v: VideoInfo, *, approve: bool, profile_ids: list[int], container_id: int | None = None
) -> tuple[int, bool]:
    """Put a video in the library and queue its download. Returns (item id, was it new).

    A blocked word in the title keeps it waiting for a parent, whatever `approve` says.
    """
    now = time.time()
    hit = blocklist.match(f"{v.title}\n{v.description}", blocklist.words(db))
    with db.conn() as c:
        row = c.execute("SELECT id FROM items WHERE source = 'local' AND external_id = ?", (v.external_id,)).fetchone()
        if row:  # never download the same video twice
            return row["id"], False
        cid = container_id or ensure_channel(c, v, now=now)
        item_id = c.execute(
            "INSERT INTO items (container_id, external_id, url, title, description, duration_s, upload_date, "
            "thumb_url, approval, blocked_reason, added_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (
                cid, v.external_id, v.url, v.title, v.description, v.duration_s, v.upload_date, v.thumb_url,
                "approved" if approve and not hit else "waiting", f"Blocked word: {hit}" if hit else "", now,
            ),
        ).lastrowid
        for pid in profile_ids:
            c.execute("INSERT OR IGNORE INTO assignments (profile_id, item_id) VALUES (?, ?)", (pid, item_id))
        c.execute("INSERT INTO jobs (item_id, created_at) VALUES (?, ?)", (item_id, now))
    return item_id, True


def rehome(c, item_id: int, v: VideoInfo) -> bool:
    """A video filed under "unknown" (YouTube gave no channel when it was added) moves to its real channel."""
    row = c.execute(
        "SELECT ct.id, ct.external_id FROM items i JOIN containers ct ON ct.id = i.container_id WHERE i.id = ?",
        (item_id,),
    ).fetchone()
    if not row or not row["external_id"].startswith("unknown:") or not v.channel_id:
        return False
    new = ensure_channel(c, v, url=f"https://www.youtube.com/channel/{v.channel_id}")
    if new == row["id"]:
        return False
    # Anyone who could see it through the old folder keeps seeing this video.
    c.execute(
        "INSERT OR IGNORE INTO assignments (profile_id, item_id) SELECT profile_id, ? FROM assignments "
        "WHERE container_id = ? AND profile_id NOT IN (SELECT profile_id FROM held_back WHERE item_id = ?)",
        (item_id, row["id"], item_id))
    c.execute("DELETE FROM held_back WHERE item_id = ?", (item_id,))  # held back belongs to the old folder (ADR 0046)
    c.execute("UPDATE items SET container_id = ? WHERE id = ?", (new, item_id))
    if not c.execute("SELECT 1 FROM items WHERE container_id = ? LIMIT 1", (row["id"],)).fetchone():
        c.execute("DELETE FROM containers WHERE id = ?", (row["id"],))
    return True


def repair_unknown(db: Database, downloader) -> int:
    """Look up videos still filed under "unknown" and move them to their channel. Returns how many moved."""
    with db.conn() as c:
        rows = c.execute(
            "SELECT i.id, i.url FROM items i JOIN containers ct ON ct.id = i.container_id "
            "WHERE ct.source = 'local' AND ct.external_id LIKE 'unknown:%' AND i.url <> '' LIMIT 50").fetchall()
    moved = 0
    for r in rows:
        try:
            v = downloader.look(r["url"], limit=1).videos[0]
        except Exception:
            continue
        with db.conn() as c:
            moved += 1 if rehome(c, r["id"], v) else 0
    return moved


def retry(db: Database, job_id: int, *, fresh: bool = True) -> None:
    """Put a failed download back in the queue. `fresh` (a parent asked) also resets its count of tries."""
    with db.conn() as c:
        c.execute(
            "UPDATE jobs SET state = 'queued', error = '', progress = 0, stopped = 0, finished_at = NULL, "
            f"retry_at = NULL, queued_at = ?{', attempts = 0' if fresh else ''} WHERE id = ? AND state = 'failed'",
            (time.time(), job_id))  # queued_at: it waits from now, not from when it was first added (stall.py)
        c.execute(
            "UPDATE items SET status = 'pending' WHERE id = (SELECT item_id FROM jobs WHERE id = ?) AND status = 'failed'",
            (job_id,),
        )


# YouTube refuses a request now and then for no lasting reason, and the same video works minutes later. So a
# failed download waits and tries again by itself: after 1 minute, then after 5 more. Only then is it "failed".
RETRY_DELAYS: tuple[float, ...] = (60, 300)
ROUTE_WAIT_S = 30  # a job the route could not take (pool busy, an exit failed) waits this long, other jobs go on
AUTO_ATTEMPTS = 6  # the 6-hourly retry job stops trying after this many tries in all; a parent can still try again


def retry_failed(db: Database, *, max_attempts: int | None = None) -> int:
    """Queue every failed download again. Ones a parent stopped stay stopped, and so do videos a parent turned
    down ("Not for them")."""
    sql = ("SELECT j.id FROM jobs j JOIN items i ON i.id = j.item_id "
           "WHERE j.state = 'failed' AND j.stopped = 0 AND i.approval <> 'hidden'")
    if max_attempts is not None:
        sql += f" AND j.attempts < {int(max_attempts)}"
    if max_attempts is not None and pacing.blocked_until(db):
        return 0  # on a break from YouTube: the next run puts them back
    with db.conn() as c:
        ids = [r[0] for r in c.execute(sql)]
    for i in ids:
        retry(db, i, fresh=max_attempts is None)
    return len(ids)


def stop(db: Database, job_id: int) -> str:
    """Stop one download. A waiting one is taken out of the queue; a running one is told to stop."""
    with db.conn() as c:
        row = c.execute("SELECT state, item_id FROM jobs WHERE id = ?", (job_id,)).fetchone()
        if not row:
            return "gone"
        if row["state"] == "queued":
            c.execute(
                "UPDATE jobs SET state = 'failed', stopped = 1, error = 'Stopped', finished_at = ? WHERE id = ?",
                (time.time(), job_id))
            c.execute("UPDATE items SET status = 'failed' WHERE id = ? AND status = 'pending'", (row["item_id"],))
            return "stopped"
    if row["state"] == "running":
        progress.request_cancel(job_id)
        return "stopping"
    return "finished"


def stop_for_items(db: Database, item_ids: list[int]) -> int:
    """Nothing more downloads for these videos: waiting and running downloads stop, and failed ones are marked
    stopped so the retry job leaves them. For an unsubscribe and for "Not for them". Returns how many it stopped."""
    if not item_ids:
        return 0
    marks = ",".join("?" for _ in item_ids)
    with db.conn() as c:
        rows = c.execute(f"SELECT id, state FROM jobs WHERE item_id IN ({marks}) AND (state IN ('queued', 'running') "
                         "OR (state = 'failed' AND stopped = 0))", item_ids).fetchall()
        failed = [r["id"] for r in rows if r["state"] == "failed"]
        if failed:
            c.execute(f"UPDATE jobs SET stopped = 1, retry_at = NULL WHERE id IN ({','.join('?' for _ in failed)})", failed)
    for r in rows:
        if r["state"] != "failed":
            stop(db, r["id"])
    return len(rows)


def _clean_partial(library_dir: Path, external_id: str) -> None:
    """Remove half-downloaded pieces of one video after a Stop."""
    if not external_id:
        return
    for p in library_dir.glob(f"*/*{glob.escape('[' + external_id + ']')}*"):
        if p.suffix in (".part", ".ytdl") or ".part-" in p.name or p.name.endswith((".part", ".ytdl")):
            try:
                p.unlink()
            except OSError:
                pass


def _rel(p: Path | None, root: Path) -> str:
    if not p:
        return ""
    try:
        return p.resolve().relative_to(root.resolve()).as_posix()
    except ValueError:
        return ""


def _subtitle(file_path: Path) -> Path | None:
    for cand in sorted(file_path.parent.glob(glob.escape(file_path.stem) + ".en*.vtt")):
        return cand
    return None


def _claim(db: Database):
    """Take the oldest queued job that is due and mark it running. None when there is none. Several downloads ask
    at once (ADR 0048), so the job is taken only if it is still queued; if another took it, the next one is tried."""
    with db.conn() as c:
        for _ in range(pool.AT_ONCE_MAX + 1):
            job = c.execute(
                "SELECT j.id, j.item_id, i.url, i.external_id FROM jobs j JOIN items i ON i.id = j.item_id "
                "WHERE j.state = 'queued' AND (j.retry_at IS NULL OR j.retry_at <= ?) ORDER BY j.id LIMIT 1",
                (time.time(),),
            ).fetchone()
            if not job:
                return None
            took = c.execute(
                "UPDATE jobs SET state = 'running', started_at = ?, attempts = attempts + 1 "
                "WHERE id = ? AND state = 'queued'", (time.time(), job["id"]))
            if took.rowcount:
                return job
    return None


def run_one(db: Database, downloader, library_dir: Path, route: str | None = None) -> bool:
    """Run the oldest queued job. Returns False when the queue is empty (or on a break from YouTube).

    `route` None: over the route in use, and the routes take turns, as ever. "pool": one of several downloads at
    once (ADR 0048); it goes over the pool only and leaves the route in use for the others alone."""
    if pacing.blocked_until(db):
        return False
    job = _claim(db)
    if not job:
        return False

    job_id = job["id"]
    last = {"saved": 0.0, "at": 0.0, "phase": ""}
    progress.start(job_id)

    def on_progress(ev) -> None:
        if progress.cancel_requested(job_id):
            raise progress.Cancelled()
        if not isinstance(ev, dict):  # a plain 0..1 fraction
            ev = {"phase": "Downloading", "fraction": float(ev)}
        now = time.time()
        frac = ev.get("fraction")
        if ev.get("route") and (ev["route"], ev.get("exit") or "") != last.get("via"):
            last["via"] = (ev["route"], ev.get("exit") or "")  # where it leaves by, for its card (ADR 0048)
            progress.update(job_id, route=ev["route"], exit=ev.get("exit") or "")
        if ev.get("phase") != last["phase"] or now - last["at"] >= 0.25:
            last["at"], last["phase"] = now, ev.get("phase") or ""
            progress.update(
                job_id, phase=ev.get("phase") or "Downloading", percent=None if frac is None else round(frac * 100, 1),
                downloaded=ev.get("downloaded", 0), total=ev.get("total", 0), speed=ev.get("speed", 0.0),
                eta=ev.get("eta"))
        if frac is not None and abs(frac - last["saved"]) >= 0.02:
            last["saved"] = frac
            with db.conn() as c:
                c.execute("UPDATE jobs SET progress = ? WHERE id = ?", (frac, job_id))

    try:
        if route:
            got = downloader.download(job["url"], on_progress, route=route)
        else:
            got = downloader.download(job["url"], on_progress)
        if progress.cancel_requested(job_id):
            raise progress.Cancelled()
        progress.set_phase(job_id, "Checking")
        info = got.info
        try:
            size = got.file_path.stat().st_size
        except OSError:
            size = 0
        hit = blocklist.match(f"{info.title}\n{info.description}", blocklist.words(db))
        segs = []
        seg_fn = getattr(downloader, "segments", None)
        if seg_fn:
            segs = seg_fn(job["external_id"], skip_categories(db))
        with db.conn() as c:
            c.execute(
                "UPDATE items SET status = 'ready', file_path = ?, thumb_path = ?, subtitle_path = ?, file_bytes = ?, "
                "duration_s = CASE WHEN ? > 0 THEN ? ELSE duration_s END, "
                "upload_date = CASE WHEN ? <> '' THEN ? ELSE upload_date END, "
                "description = CASE WHEN ? <> '' THEN ? ELSE description END WHERE id = ?",
                (
                    _rel(got.file_path, library_dir), _rel(got.thumb_path, library_dir),
                    _rel(_subtitle(got.file_path), library_dir), files_bytes(got.file_path),
                    info.duration_s, info.duration_s,
                    info.upload_date, info.upload_date, info.description, info.description, job["item_id"],
                ),
            )
            if hit:
                c.execute(
                    "UPDATE items SET approval = CASE WHEN approval = 'approved' THEN 'waiting' ELSE approval END, "
                    "blocked_reason = ? WHERE id = ?",
                    (f"Blocked word: {hit}", job["item_id"]),
                )
            c.execute("DELETE FROM segments WHERE item_id = ? AND origin = 'sponsorblock'", (job["item_id"],))
            for s in segs:
                c.execute(
                    "INSERT INTO segments (item_id, start_s, end_s, category) VALUES (?, ?, ?, ?)",
                    (job["item_id"], s["start_s"], s["end_s"], s["category"]),
                )
            if info.channel_title:
                c.execute(
                    "UPDATE containers SET title = ? WHERE id = (SELECT container_id FROM items WHERE id = ?) "
                    "AND title = 'Unknown'",
                    (info.channel_title, job["item_id"]),
                )
            rehome(c, job["item_id"], info)
            c.execute(
                "UPDATE jobs SET state = 'done', progress = 1, bytes = ?, finished_at = ?, error = '', retry_at = NULL "
                "WHERE id = ?",
                (size, time.time(), job_id),
            )
        pacing.note_success(db)
        turn = None if route else getattr(downloader, "next_route", None)
        if turn:  # downloads take turns over the routes there are, so no one address carries the whole queue
            db.set_setting(pacing.ADDRESS, turn() or "")
    except progress.Cancelled:
        log.info("download stopped by a parent for item %s", job["item_id"])
        _clean_partial(library_dir, job["external_id"])
        with db.conn() as c:
            c.execute(
                "UPDATE jobs SET state = 'failed', stopped = 1, error = 'Stopped', finished_at = ? WHERE id = ?",
                (time.time(), job_id))
            c.execute("UPDATE items SET status = 'failed' WHERE id = ?", (job["item_id"],))
    except Exception as exc:  # a failed download must never stop the queue
        if isinstance(exc, pool.RouteTrouble):  # the download pool had nothing free or was down: not this video's fault
            if route:
                log.warning("%s; this download waits for the pool", exc)
            else:
                db.set_setting(pacing.ADDRESS, getattr(downloader, "address", None) or "")
                log.warning("%s; going on over %s", exc, getattr(downloader, "address", None) or "the system's route")
            with db.conn() as c:
                # A short wait before it is tried again, so a pool with nothing free is not asked in a tight loop.
                c.execute("UPDATE jobs SET state = 'queued', progress = 0, attempts = max(attempts - 1, 0), "
                          "error = ?, retry_at = ? WHERE id = ?", (str(exc)[:2000], time.time() + ROUTE_WAIT_S, job_id))
            return True
        if pacing.is_block(exc):  # YouTube wants a break: not this video's fault, so no try is used up
            if route:
                # One of several at once, over the pool: the pool was told, rests that address and moves the exit.
                # The others go on, and so does this one on another exit. The route in use is not touched.
                moved = downloader.refused_over_pool()
                if moved:
                    log.warning("YouTube refused one of the pool's addresses (%s); the others go on", str(exc)[:120])
            else:
                switch = getattr(downloader, "switch_address", None)
                moved = switch() if switch else None
                pacing.keep_refused(db, downloader)  # a restart goes on resting the route YouTube just refused
                if moved:  # it refuses an address, not us: another route may be welcome, so no break yet
                    db.set_setting(pacing.ADDRESS, moved)
                    log.warning("YouTube refused this address (%s); going on over %s", str(exc)[:120], moved)
            if not moved:
                until = pacing.note_block(db)
                log.warning("YouTube asked for a break (%s); downloads wait until %s", str(exc)[:120], time.ctime(until))
            with db.conn() as c:
                c.execute("UPDATE jobs SET state = 'queued', progress = 0, attempts = max(attempts - 1, 0), "
                          "error = ?, retry_at = NULL WHERE id = ?", (str(exc)[:2000], job_id))
            return True
        with db.conn() as c:
            tries = c.execute("SELECT attempts FROM jobs WHERE id = ?", (job_id,)).fetchone()[0]
            if tries <= len(RETRY_DELAYS):  # wait a little and try again before calling it failed
                wait = RETRY_DELAYS[tries - 1]
                log.info("download of item %s failed (try %s), trying again in %ss: %s", job["item_id"], tries, wait, exc)
                c.execute(
                    "UPDATE jobs SET state = 'queued', progress = 0, error = ?, retry_at = ? WHERE id = ?",
                    (str(exc)[:2000], time.time() + wait, job_id))
            else:
                log.warning("download failed for item %s after %s tries: %s", job["item_id"], tries, exc)
                c.execute(
                    "UPDATE jobs SET state = 'failed', error = ?, finished_at = ?, retry_at = NULL WHERE id = ?",
                    (str(exc)[:2000], time.time(), job_id))
                c.execute("UPDATE items SET status = 'failed' WHERE id = ?", (job["item_id"],))
    finally:
        progress.clear(job_id)
    return True


def files_bytes(file_path: Path) -> int:
    """What one downloaded video takes: the video and the files beside it that share its name (picture, info,
    subtitles). One look in one folder."""
    total = 0
    for p in file_path.parent.glob(glob.escape(file_path.stem) + ".*"):
        try:
            total += p.stat().st_size
        except OSError:
            pass
    return total


def library_bytes(db: Database, library_dir: Path) -> int:
    """What the downloaded videos take, added up from what each download recorded. It was a walk over every file in
    the library, once a minute while downloads ran, and on every visit to Settings (2026-12-20): slow over Unraid's
    shared folders, and nothing the database did not already know. Every way a video's files go also removes its row,
    so the sum stays right. A video with no size yet (downloaded before sizes were kept) has its files looked at once."""
    with db.conn() as c:
        todo = c.execute("SELECT id, file_path FROM items WHERE source = 'local' AND status = 'ready' "
                         "AND file_path != '' AND file_bytes IS NULL").fetchall()
    if todo:
        sizes = [(files_bytes(library_dir / r["file_path"]), r["id"]) for r in todo]
        with db.conn() as c:
            c.executemany("UPDATE items SET file_bytes = ? WHERE id = ?", sizes)
    with db.conn() as c:
        return int(c.execute("SELECT coalesce(sum(file_bytes), 0) FROM items "
                             "WHERE source = 'local' AND status = 'ready'").fetchone()[0])


def storage_full(db: Database, library_dir: Path) -> bool:
    """True when the library has reached the size cap set in the page (ADR 0005). Recorded for the page to show."""
    cap_gb = int(db.get_setting("storage_cap_gb") or 500)
    full = library_bytes(db, library_dir) >= cap_gb * 1e9
    if (db.get_setting("storage_full") == "1") != full:
        db.set_setting("storage_full", "1" if full else "0")
        if not full:
            stall.note_free(db)  # room again: "nothing downloaded for a day" counts from now
    return full


STAGGER_S = 10.0  # at startup the downloads at once begin this far apart, not all in the same second

_waiting_lock = threading.Lock()
_waiting_for_pool: set[int] = set()  # the downloads at once that have nothing to do because the pool has no exit free


def at_once(db: Database, downloader) -> int:
    """How many downloads may run together now (ADR 0048). More than one only while a pool is in use: each one over
    the pool is its own job, so each leaves by its own exit."""
    if not getattr(getattr(downloader, "pool", None), "pool", None):
        return 1
    return pool.at_once(db)


def waiting_for_pool() -> int:
    """How many of the downloads at once are held up for want of a free exit. For the Downloads page."""
    with _waiting_lock:
        return len(_waiting_for_pool)


def _note_waiting(index: int, waiting: bool) -> None:
    with _waiting_lock:
        (_waiting_for_pool.add if waiting else _waiting_for_pool.discard)(index)


class _Line(threading.Thread):
    """One download at a time, one after another. Line 0 is the one there has always been: it takes turns over all
    the routes. The others (ADR 0048) go over the pool only, and stand by while the pool has no exit free."""

    def __init__(self, worker: "Worker", index: int, wait_first: float = 0.0):
        super().__init__(name=f"kidtube-downloads-{index}", daemon=True)
        self.worker, self.index, self.wait_first = worker, index, wait_first
        self.route = pool.ROUTE if index else None

    def run(self) -> None:
        w = self.worker
        try:
            w._halt.wait(self.wait_first)
            while not w._halt.is_set() and self.index < at_once(w.db, w.downloader):
                _note_waiting(self.index, False)
                if w.db.get_setting("downloads_paused") == "1" or pacing.blocked_until(w.db):
                    w._halt.wait(5)
                    continue
                if w.full:
                    w._halt.wait(30)
                    continue
                if self.route and not w.downloader.pool.usable():
                    _note_waiting(self.index, True)
                    w._halt.wait(10)
                    continue
                try:
                    worked = run_one(w.db, w.downloader, w.library_dir, self.route)
                except Exception:
                    log.exception("job worker error")
                    worked = False
                w._halt.wait((pacing.gap(w.db) if w.delay_s is None else w.delay_s) if worked else 2.0)
        finally:
            _note_waiting(self.index, False)


class Worker(threading.Thread):
    """Keeps the downloads going: as many lines as there are downloads at once, each running one after another."""

    def __init__(self, db: Database, downloader, library_dir: Path, delay_s: float | None = None):
        super().__init__(name="kidtube-downloads", daemon=True)
        self.db, self.downloader, self.library_dir = db, downloader, library_dir
        self.delay_s = delay_s  # a fixed wait between downloads; None for the usual varying one (pacing.gap)
        self._halt = threading.Event()
        self._size_checked = 0.0
        self.full = False
        self._lines: dict[int, _Line] = {}

    def run(self) -> None:
        with self.db.conn() as c:  # jobs cut off by a restart go back in the queue
            c.execute("UPDATE jobs SET state = 'queued', progress = 0 WHERE state = 'running'")
        first = True
        while not self._halt.is_set():
            try:
                if time.time() - self._size_checked > 60:
                    self._size_checked = time.time()
                    self.full = storage_full(self.db, self.library_dir)
                # A line beyond the number set ends by itself after the download it is on; one that is missing
                # (the number went up, or the pool came into use) is started.
                for i in range(at_once(self.db, self.downloader)):
                    if i not in self._lines or not self._lines[i].is_alive():
                        self._lines[i] = _Line(self, i, STAGGER_S * i if first else 0.0)
                        self._lines[i].start()
                first = False
            except Exception:
                log.exception("job worker error")
            self._halt.wait(2)

    def stop(self) -> None:
        self._halt.set()
