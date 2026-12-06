"""Set a new parents' password from the server, for a parent who is locked out of the admin page.

    docker exec -it kidtube python -m app.reset_password

It asks for the new password twice (nothing is echoed or logged), stores it the same way the page does, and signs
out every browser that was signed in. Run it inside the container, where KIDTUBE_DATA_DIR points at the live data.
"""
from __future__ import annotations

import getpass
import sys

from .config import Config
from .db import Database
from .security import hash_password

MIN_LEN = 6  # the same minimum as the page (api/admin.py)


def reset(db: Database, password: str) -> None:
    if len(password) < MIN_LEN:
        raise ValueError(f"Use at least {MIN_LEN} characters.")
    db.set_setting("admin_password", hash_password(password))
    db.set_setting("session_gen", str(int(db.get_setting("session_gen") or 0) + 1))


def main() -> int:
    cfg = Config.from_env()
    if not cfg.db_path.exists():
        print(f"No database at {cfg.db_path}. Run this inside the kidtube container.", file=sys.stderr)
        return 1
    first = getpass.getpass("New parents' password: ")
    if first != getpass.getpass("Same again: "):
        print("The two didn't match. Nothing changed.", file=sys.stderr)
        return 1
    try:
        reset(Database(cfg.db_path), first)
    except ValueError as exc:
        print(f"{exc} Nothing changed.", file=sys.stderr)
        return 1
    print("Done. Every browser was signed out; sign in with the new password.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
