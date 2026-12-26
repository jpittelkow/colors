"""Settings › Download pool: a shared pool of VPN exits as one more download route (ADR 0004, revision 2026-12-07).

The app's key is checked with the pool before it is saved, and never sent back to the page: only its last four.
"""
from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field

from ..db import Database
from ..downloads import jobs, pool
from .admin import require_admin

router = APIRouter(prefix="/api/admin", dependencies=[Depends(require_admin)])


def _db(request: Request) -> Database:
    return request.app.state.db


def _apply(request: Request) -> None:
    """Hand the saved pool (or none) to the downloader, if it takes one."""
    set_pool = getattr(request.app.state.downloader, "set_pool", None)
    if set_pool:
        set_pool(pool.load(_db(request)))


def _check(p: pool.Pool) -> dict:
    st = p.status()
    yt = next((s for s in st.get("sites") or [] if s.get("site") == pool.SITE), None)
    return {"exits_in_service": int(st.get("exits_in_service") or 0), "jobs_now": int(st.get("jobs_now") or 0),
            "youtube_free": None if yt is None else int(yt.get("usable_now") or 0),
            "youtube_next_free": (yt or {}).get("next_free") or None}


@router.get("/download-pool")
def pool_get(request: Request) -> dict:
    db = _db(request)
    out = pool.describe(db)
    out["in_use"] = getattr(request.app.state.downloader, "address", None) == pool.ROUTE
    # Downloads at once (ADR 0048): the number set, and how many run now.
    out["at_once"], out["at_once_max"] = pool.at_once(db), pool.AT_ONCE_MAX
    with db.conn() as c:
        out["downloading_now"] = c.execute("SELECT count(*) FROM jobs WHERE state = 'running'").fetchone()[0]
    return out


class PoolIn(BaseModel):
    proxy: str = Field(max_length=200)
    api: str = Field(max_length=200)
    app: str = Field(default="colors", max_length=40)
    key: str | None = Field(default=None, max_length=300)  # empty: keep the saved one


@router.put("/download-pool")
def pool_put(body: PoolIn, request: Request) -> dict:
    db = _db(request)
    old = pool.load(db) if db.get_setting(pool.KEYS["key"]) else None
    key = (body.key or "").strip() or (db.get_setting(pool.KEYS["key"]) or "")
    try:
        trial = pool.Pool(pool._hostport(body.proxy), pool._base(body.api), body.app.strip(), key)
    except ValueError:
        trial = None
    if trial and key:
        try:
            _check(trial)  # the key and the page address are right before anything is saved
        except pool.PoolError as exc:
            raise HTTPException(422, f"{exc} Nothing was changed.")
    try:
        pool.save(db, body.proxy, body.api, body.app, body.key)
    except ValueError as exc:
        raise HTTPException(422, str(exc))
    if old is None:
        db.set_setting(pool.KEYS["on"], "1")
    _apply(request)
    return pool_get(request)


class OnIn(BaseModel):
    on: bool


@router.post("/download-pool/on")
def pool_on(body: OnIn, request: Request) -> dict:
    db = _db(request)
    if body.on and not pool.describe(db)["configured"]:
        raise HTTPException(422, "Set up the pool first.")
    db.set_setting(pool.KEYS["on"], "1" if body.on else "0")
    _apply(request)
    return pool_get(request)


class AtOnceIn(BaseModel):
    at_once: int = Field(ge=1, le=pool.AT_ONCE_MAX)


@router.post("/download-pool/at-once")
def pool_at_once(body: AtOnceIn, request: Request) -> dict:
    """How many videos download together while the pool is in use. The worker picks the new number up by itself:
    more start within seconds, fewer once the ones in progress finish."""
    _db(request).set_setting(pool.AT_ONCE, str(body.at_once))
    return pool_get(request)


@router.post("/download-pool/check")
def pool_check(request: Request) -> dict:
    p = pool.load(_db(request))
    if not p:
        raise HTTPException(422, "The pool is not set up, or it is switched off.")
    try:
        return _check(p)
    except pool.PoolError as exc:
        raise HTTPException(502, str(exc))


@router.delete("/download-pool")
def pool_delete(request: Request) -> dict:
    pool.clear(_db(request))
    _apply(request)
    return pool_get(request)
