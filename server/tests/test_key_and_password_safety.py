"""Keys stay masked and can be turned off; a locked-out parent can reset the password from the server."""
from __future__ import annotations

from fastapi.testclient import TestClient

from app import reset_password
from app.security import check_password
from app.sources import plex

A = "/api/automation/v1"


def test_automation_key_is_masked_revealed_on_purpose_and_can_be_turned_off(env):
    assert env.client.get("/api/admin/automation").json()["has_key"] is False
    key = env.client.post("/api/admin/automation/key").json()["key"]

    listed = env.client.get("/api/admin/automation").json()
    assert "key" not in listed and listed["has_key"] is True and listed["hint"] == f"…{key[-4:]}"
    assert env.client.post("/api/admin/automation/key/reveal").json()["key"] == key

    ha = TestClient(env.app, headers={"Authorization": f"Bearer {key}"})
    assert ha.get(f"{A}/status").status_code == 200
    assert env.client.delete("/api/admin/automation/key").json()["has_key"] is False
    assert ha.get(f"{A}/status").status_code == 401
    assert env.client.post("/api/admin/automation/key/reveal").status_code == 404


def test_key_routes_need_the_admin(env):
    anon = TestClient(env.app)
    for method, path in (("get", "/api/admin/automation"), ("post", "/api/admin/automation/key/reveal"),
                         ("delete", "/api/admin/automation/key"), ("delete", "/api/admin/plex")):
        assert getattr(anon, method)(path).status_code == 401, path


def test_plex_disconnect_forgets_the_token_even_over_the_environment(env, monkeypatch):
    monkeypatch.setattr(plex, "_get", lambda db, path, **p: {"friendlyName": "Home server"})
    monkeypatch.setenv("KIDTUBE_PLEX_TOKEN", "env-token")
    env.client.put("/api/admin/plex", json={"url": "http://plex.test:32400", "token": "db-token"})
    assert env.client.get("/api/admin/plex").json()["connected"] is True

    assert env.client.delete("/api/admin/plex").json()["connected"] is False
    assert env.db.get_setting("plex_token") == ""
    assert plex.config(env.db)[1] == ""  # the env token does not sneak back in
    # reconnecting to the same address needs the token again
    assert env.client.put("/api/admin/plex", json={"url": "http://plex.test:32400"}).status_code == 422
    assert env.client.put("/api/admin/plex", json={"url": "http://plex.test:32400", "token": "new"}).json()["connected"] is True
    assert plex.config(env.db)[1] == "new"


def test_reset_password_sets_it_and_signs_everyone_out(env):
    env.client.post("/api/admin/auth/setup", json={"password": "first-one"})
    signed_in = env.client.get("/api/admin/auth").json()
    assert signed_in["authed"] is True

    reset_password.reset(env.db, "brand-new")
    assert check_password("brand-new", env.db.get_setting("admin_password"))
    assert env.client.get("/api/admin/auth").json()["authed"] is False  # old cookie no longer valid
    try:
        reset_password.reset(env.db, "short")
    except ValueError:
        pass
    else:
        raise AssertionError("a short password was accepted")
