"""One process: the admin API and page, the TV API, streaming and the download worker (ADR 0003)."""
from __future__ import annotations

import logging
import os
import re
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles

from . import background, logs
from .api import admin, ai, automation, download_pool, downloads, extras, manage, tv
from .channel_pics import ChannelPics
from .config import Config
from .db import Database, migrate
from .downloads.cookies import Cookies
from .downloads.jobs import Worker
from .downloads import pacing, pool, ytdlp_update
from .downloads.ytdlp import YtDlp
from .jobs_registry import Registry
from .security import Signer, hash_password

STATIC_DIR = Path(__file__).parent / "static"


class FreshStaticFiles(StaticFiles):
    """The parents' page: the browser checks back every load (a cheap 304 when nothing changed), so a deploy shows at
    once. Without a Cache-Control header browsers guessed, and kept running yesterday's app.js after an update."""

    async def get_response(self, path, scope):
        response = await super().get_response(path, scope)
        response.headers["Cache-Control"] = "no-cache"
        return response


def create_app(cfg: Config | None = None, downloader=None) -> FastAPI:
    cfg = cfg or Config.from_env()
    cfg.data_dir.mkdir(parents=True, exist_ok=True)
    cfg.library_dir.mkdir(parents=True, exist_ok=True)
    ytdlp_update.activate(cfg.data_dir)  # a yt-dlp updated from the page, when newer than the image's
    migrate(cfg.db_path, cfg.migrations_dir)
    db = Database(cfg.db_path)
    first_password = os.environ.get("KIDTUBE_ADMIN_PASSWORD", "")
    if first_password and db.get_setting("admin_password") is None and len(first_password) >= 6:
        db.set_setting("admin_password", hash_password(first_password))

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        threads = []
        if cfg.run_worker:
            threads = [Worker(db, app.state.downloader, cfg.library_dir), app.state.registry]
            for t in threads:
                t.start()
        yield
        for t in threads:
            t.stop()

    app = FastAPI(title="colors", lifespan=lifespan, docs_url=None, redoc_url=None)
    logs.install(app)
    app.state.cfg = cfg
    app.state.db = db
    app.state.signer = Signer(db)
    app.state.proxy_secret = _read_proxy_secret(cfg.data_dir / "proxy-secret")
    if downloader is None:
        downloader = YtDlp(cfg.library_dir, cfg.data_dir / "cookies.txt", cfg.ffmpeg_dir, cfg.pot_url,
                           cfg.routes)
        pool.seed_from_env(db, dict(os.environ))  # first start only; Settings › Download pool after that
        downloader.set_pool(pool.load(db))
        pacing.resume(db, downloader)  # go on with the route used last; the routes YouTube refused keep resting
    app.state.downloader = downloader
    app.state.cookies = Cookies(cfg.data_dir, db, downloader)  # the YouTube sign-in file (ADR 0004)
    app.state.pics = ChannelPics(db, app.state.downloader, cfg.data_dir)
    app.state.registry = Registry(db, app.state, background.all_jobs())

    app.include_router(admin.router)
    app.include_router(manage.router)
    app.include_router(automation.router)
    app.include_router(automation.admin_router)
    app.include_router(extras.router)
    app.include_router(downloads.router)
    app.include_router(ai.router)
    app.include_router(download_pool.router)
    app.include_router(tv.router)

    @app.get("/healthz")
    def healthz() -> dict:
        with db.conn() as c:
            c.execute("SELECT 1").fetchone()
        return {"ok": True}

    @app.get("/")
    def root() -> RedirectResponse:
        return RedirectResponse("admin/")  # relative: also right under a path prefix

    @app.get("/avatars/custom/{name}")
    def custom_avatar(name: str, request: Request) -> FileResponse:
        """A parent-uploaded profile picture: for the parents' page or a paired TV only (ADR 0036)."""
        if not admin._authed(request):
            row = tv._device_row(request)  # 401 without a TV token
            if row["paired_at"] is None:
                raise HTTPException(403)
        if not re.fullmatch(r"\d+-[0-9a-f]{16}\.(png|jpg|webp|gif)", name):
            raise HTTPException(404)
        f = cfg.data_dir / "avatars" / name
        if not f.is_file():
            raise HTTPException(404)
        return FileResponse(f, headers={"Cache-Control": "private, max-age=604800"})

    extras.EXTRA_AVATAR_DIR = cfg.data_dir / "characters"

    @app.get("/avatars/{name}.svg")
    def character(name: str) -> FileResponse:
        """A character picture, the household's own (data dir) or built in. No scripts run in an SVG opened alone."""
        f = extras.avatar_file(name)
        if not f:
            raise HTTPException(404)
        return FileResponse(f, media_type="image/svg+xml", headers={
            "Cache-Control": "public, max-age=86400", "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'"})

    app.mount("/avatars", StaticFiles(directory=STATIC_DIR / "avatars"), name="avatars")
    app.mount("/admin", FreshStaticFiles(directory=STATIC_DIR / "admin", html=True), name="admin")
    return app


def _read_proxy_secret(f: Path) -> str:
    """ADR 0043. Read once at start-up. An unreadable file means no proxy is trusted, not a server that won't start."""
    try:
        return f.read_text(encoding="utf-8").strip() if f.is_file() else ""
    except OSError as e:
        logging.getLogger("kidtube").warning("Can't read %s (%s): the Home Assistant panel will ask for the password", f, e)
        return ""


def app_from_env() -> FastAPI:
    cfg = Config.from_env()
    logs.setup(cfg.data_dir)  # console + <data>/logs, rotated every few days
    return create_app(cfg)
