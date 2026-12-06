"""The YouTube cookies file: a spare Google account's sign-in, for when YouTube stops downloads and asks to sign in
(ADR 0004). Parents add, check and remove it on Settings › YouTube sign-in (mockups: docs/design/mockups.md).

Files in the data folder, all mode 600, never shown on the page:
- cookies.txt          in use: yt-dlp reads it (and writes refreshed cookies back into it).
- cookies.refused.txt  YouTube stopped accepting it at a check: kept for "Check now", not used for downloads.

A file is only put in use after YouTube accepts it, so a bad upload never replaces a good one.
"""
from __future__ import annotations

import os
import shutil
import tempfile
import time
from dataclasses import dataclass
from pathlib import Path

from ..db import Database

MAX_BYTES = 1_000_000
HEADERS = ("# Netscape HTTP Cookie File", "# HTTP Cookie File")
YOUTUBE = ("youtube.com", "google.com")
# Settings keys.
ADDED, CHECKED, CHECK_OK, CHECK_ERROR = "cookies_added", "cookies_checked", "cookies_check_ok", "cookies_check_error"


class Refused(ValueError):
    """The file can't be used; the message is for the parent."""


@dataclass
class Summary:
    youtube: int          # cookies for youtube.com / google.com
    first_expiry: int | None  # unix time the first of them runs out; None if all are session cookies


def summarize(data: bytes, now: float | None = None) -> Summary:
    """Check a cookies.txt file's shape and count what matters. Raises Refused with a message for the parent."""
    now = time.time() if now is None else now
    if len(data) > MAX_BYTES:
        raise Refused("The file is over 1 MB. A cookies file is a few KB.")
    try:
        text = data.decode("utf-8-sig")
    except UnicodeDecodeError:
        raise Refused("That isn't a cookies file. Export it as cookies.txt (the “Netscape” format) and try again.")
    lines = [ln.rstrip("\r") for ln in text.split("\n")]
    first = next((ln for ln in lines if ln.strip()), "")
    if not first.startswith(HEADERS):
        raise Refused("That isn't a cookies file. Export it as cookies.txt (the “Netscape” format) and try again.")
    count, expiries, live = 0, [], 0
    for ln in lines:
        if ln.startswith("#HttpOnly_"):
            ln = ln[len("#HttpOnly_"):]
        elif not ln.strip() or ln.startswith("#"):
            continue
        parts = ln.split("\t")
        if len(parts) != 7:
            raise Refused("That isn't a cookies file. Export it as cookies.txt (the “Netscape” format) and try again.")
        domain = parts[0].lstrip(".").lower()
        if not any(domain == d or domain.endswith("." + d) for d in YOUTUBE):
            continue
        count += 1
        try:
            exp = int(parts[4] or 0)
        except ValueError:
            exp = 0
        if exp == 0 or exp > now:
            live += 1
        if exp > now:
            expiries.append(exp)
    if not count:
        raise Refused("No YouTube cookies in this file. Export it from youtube.com while signed in.")
    if not live:
        raise Refused("These cookies have expired. Export a fresh file.")
    return Summary(count, min(expiries) if expiries else None)


class Cookies:
    def __init__(self, data_dir: Path, db: Database, downloader) -> None:
        self.file = data_dir / "cookies.txt"
        self.refused = data_dir / "cookies.refused.txt"
        self.db, self.downloader = db, downloader

    # ---- reading ---------------------------------------------------------------------------------------------------

    def state(self) -> str:
        """off | in_use | not_accepted"""
        if self.file.exists():
            return "in_use"
        return "not_accepted" if self.refused.exists() else "off"

    def status(self) -> dict:
        state = self.state()
        out: dict = {"state": state}
        current = self.file if state == "in_use" else self.refused if state == "not_accepted" else None
        if current:
            try:
                s = summarize(current.read_bytes())
                out["youtube_cookies"], out["first_expiry"] = s.youtube, s.first_expiry
            except Refused:
                out["youtube_cookies"], out["first_expiry"] = None, None
            out["added"] = _num(self.db.get_setting(ADDED))
            out["checked"] = _num(self.db.get_setting(CHECKED))
            out["check_ok"] = self.db.get_setting(CHECK_OK) == "1"
            out["check_error"] = self.db.get_setting(CHECK_ERROR) or ""
        return out

    # ---- changing --------------------------------------------------------------------------------------------------

    def add(self, data: bytes) -> dict:
        """Check a new file with YouTube and put it in use only if YouTube accepts it."""
        summarize(data)  # Refused for the wrong shape, before YouTube is asked anything
        with tempfile.TemporaryDirectory(dir=self.file.parent) as tmp:
            trial = Path(tmp) / "cookies.txt"
            _write_private(trial, data)
            problem = self._ask_youtube(trial)
            if problem:
                raise Refused(f"YouTube didn't accept these cookies: {problem} Nothing was changed.")
            _write_private(self.file.with_suffix(".new"), trial.read_bytes())  # yt-dlp may have refreshed them
            os.replace(self.file.with_suffix(".new"), self.file)
        self.refused.unlink(missing_ok=True)
        now = str(int(time.time()))
        self.db.set_setting(ADDED, now)
        self._record(True, "")
        return self.status()

    def check(self) -> dict:
        """Ask YouTube whether the file in use (or the one it last refused) still works, and act on the answer:
        a refused file stops being used; a file accepted again goes back in use."""
        current = self.file if self.file.exists() else self.refused if self.refused.exists() else None
        if current is None:
            return self.status()
        with tempfile.TemporaryDirectory(dir=self.file.parent) as tmp:
            trial = Path(tmp) / "cookies.txt"
            shutil.copyfile(current, trial)  # never let a check write into the file downloads use
            problem = self._ask_youtube(trial)
        if problem and current == self.file:
            os.replace(self.file, self.refused)
        elif not problem and current == self.refused:
            os.replace(self.refused, self.file)
        self._record(not problem, problem)
        return self.status()

    def remove(self) -> dict:
        self.file.unlink(missing_ok=True)
        self.refused.unlink(missing_ok=True)
        for key in (ADDED, CHECKED, CHECK_OK, CHECK_ERROR):
            self.db.set_setting(key, "")
        return self.status()

    # ---- helpers ---------------------------------------------------------------------------------------------------

    def _ask_youtube(self, path: Path) -> str:
        """Empty when YouTube treats these cookies as signed in, else a short reason."""
        try:
            ok = self.downloader.check_cookies(path)
        except Exception as exc:  # noqa: BLE001  network trouble, yt-dlp errors: a reason, not a crash
            return _reason(str(exc))
        return "" if ok else "the account looks signed out."

    def _record(self, ok: bool, error: str) -> None:
        self.db.set_setting(CHECKED, str(int(time.time())))
        self.db.set_setting(CHECK_OK, "1" if ok else "0")
        self.db.set_setting(CHECK_ERROR, error)


def _reason(msg: str) -> str:
    low = msg.lower()
    if "login" in low or "sign in" in low or "signed" in low:
        return "the account looks signed out."
    if "timed out" in low or "timeout" in low:
        return "YouTube didn't answer in time."
    return "YouTube answered with an error."


def _write_private(path: Path, data: bytes) -> None:
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "wb") as f:
        f.write(data)
    try:
        os.chmod(path, 0o600)
    except OSError:
        pass


def _num(v: str | None) -> int | None:
    return int(v) if v and v.isdigit() else None
