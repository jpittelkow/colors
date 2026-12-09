"""ADR 0047: a channel is a place you can go. The TV is told a video's channel wherever it can go there, only ever
from the pipeline; the parents' page can look at a YouTube channel before the library has it."""
from __future__ import annotations

from fastapi.testclient import TestClient

V = "/api/tv/v1"
A = "/api/admin"


def _profile(env, name="Sam") -> int:
    return env.client.post(f"{A}/profiles", json={"name": name}).json()["id"]


def _add(env, vid, **kw) -> int:
    r = env.client.post(f"{A}/add", json={"urls": [f"https://example.test/watch?v={vid}"], "approve": True, **kw}).json()
    return (r["added"] or r["already_in_library"])[0]


def _container(env, item) -> int:
    with env.db.conn() as c:
        return c.execute("SELECT container_id FROM items WHERE id = ?", (item,)).fetchone()[0]


# ---- the TV ----------------------------------------------------------------------------------------------------------


def test_home_rows_name_their_channel_and_its_picture(env):
    sam = _profile(env)
    tv = env.pair()["client"]
    a, b = _add(env, "a"), _add(env, "b")
    env.run_jobs()
    cid = _container(env, a)
    rows = tv.get(f"{V}/home", params={"profile_id": sam}).json()["rows"]
    row = next(r for r in rows if r.get("container_id") == cid)
    ch = row["channel"]
    assert (ch["id"], ch["title"], ch["count"], ch["round"]) == (cid, "Trains", 2, False)
    # No picture of its own yet: one of its videos stands in, and that picture is one he may see.
    assert ch["picture"].startswith(f"{V}/thumb/") and tv.get(ch["picture"]).status_code == 200
    # The rows that are not a channel (New, Continue watching) name none.
    assert all("channel" not in r for r in rows if "container_id" not in r)

    assert env.app.state.pics.fetch("chan1", url="https://example.test/a.jpg")
    ch = next(r for r in tv.get(f"{V}/home", params={"profile_id": sam}).json()["rows"] if r.get("container_id") == cid)["channel"]
    assert ch["round"] is True and ch["picture"] == f"{V}/channel-picture/{cid}?profile_id={sam}"
    assert tv.get(ch["picture"]).status_code == 200 and b


def test_the_channel_page_and_play_say_the_channel(env):
    sam = _profile(env)
    tv = env.pair()["client"]
    a = _add(env, "a")
    env.run_jobs()
    cid = _container(env, a)
    page = tv.get(f"{V}/container/{cid}", params={"profile_id": sam}).json()
    assert page["title"] == "Trains" and page["round"] is False and page["picture"].startswith(f"{V}/thumb/")
    played = tv.post(f"{V}/play", json={"profile_id": sam, "item_id": a}).json()
    assert played["channel"] == {"id": cid, "title": "Trains", "picture": f"{V}/thumb/{a}?profile_id={sam}", "round": False}


def test_a_channel_he_may_not_see_is_never_named(env):
    """The server decides (ADR 0022): for Alex, Sam's channel is not there. Not on Home, not in search, not by id."""
    sam, alex = _profile(env, "Sam"), _profile(env, "Alex")
    tv = env.pair()["client"]
    env.fake.channel_of["b"] = ("chan2", "Boats")
    a = _add(env, "a", profile_ids=[sam])
    b = _add(env, "b", profile_ids=[alex])
    env.run_jobs()
    trains, boats = _container(env, a), _container(env, b)

    home = lambda p: [r["channel"]["title"] for r in tv.get(f"{V}/home", params={"profile_id": p}).json()["rows"] if "channel" in r]
    assert home(sam) == ["Trains"] and home(alex) == ["Boats"]
    found = lambda p, q: [c["title"] for c in tv.get(f"{V}/search", params={"profile_id": p, "q": q}).json()["channels"]]
    assert found(sam, "trains") == ["Trains"] and found(alex, "trains") == []
    assert found(alex, "boa") == ["Boats"] and found(sam, "boats") == []
    assert tv.get(f"{V}/container/{trains}", params={"profile_id": alex}).status_code == 404
    assert tv.get(f"{V}/container/{boats}", params={"profile_id": alex}).status_code == 200
    # Play: Alex cannot start Sam's video, so no answer names its channel to him.
    assert tv.post(f"{V}/play", json={"profile_id": alex, "item_id": a}).status_code == 403


def test_tv_search_puts_matching_channels_first(env):
    sam = _profile(env)
    tv = env.pair()["client"]
    env.fake.channel_of["b"] = ("chan2", "Boats and trains")
    a, b = _add(env, "a"), _add(env, "b")
    env.run_jobs()
    got = tv.get(f"{V}/search", params={"profile_id": sam, "q": "trains"}).json()
    assert [c["title"] for c in got["channels"]] == ["Boats and trains", "Trains"]  # A to Z
    assert {c["id"] for c in got["channels"]} == {_container(env, a), _container(env, b)}
    assert all(c["count"] == 1 for c in got["channels"])
    assert {c["id"] for c in got["cards"]} == {a, b}  # videos found by their channel's name, as before
    # A word only in a video's title finds the video and no channel.
    got = tv.get(f"{V}/search", params={"profile_id": sam, "q": "video"}).json()
    assert got["channels"] == [] and len(got["cards"]) == 2
    assert tv.get(f"{V}/search", params={"profile_id": sam, "q": " "}).json() == {"id": 0, "title": "", "channels": [], "cards": []}


def test_the_last_one_leaves_only_its_own_channel(env):
    """Once the last one is chosen, a channel's page holds only that video, and other channels are gone."""
    sam = _profile(env)
    tv = env.pair()["client"]
    env.fake.channel_of["b"] = ("chan2", "Boats")
    a, a2, b = _add(env, "a"), _add(env, "a2"), _add(env, "b")
    env.run_jobs()
    env.client.post(f"{A}/kids/{sam}/lastone", json={})
    assert tv.post(f"{V}/play", json={"profile_id": sam, "item_id": a}).status_code == 200
    page = tv.get(f"{V}/container/{_container(env, a)}", params={"profile_id": sam}).json()
    assert [c["id"] for c in page["cards"]] == [a] and a2
    assert tv.get(f"{V}/container/{_container(env, b)}", params={"profile_id": sam}).status_code == 404
    assert [c["title"] for c in tv.get(f"{V}/search", params={"profile_id": sam, "q": "boats"}).json()["channels"]] == []


# ---- the parents' page -----------------------------------------------------------------------------------------------


def test_search_results_say_which_channels_the_library_has(env):
    got = env.client.get(f"{A}/search", params={"q": "trains"}).json()
    assert got and all(v["container_id"] is None and v["channel_id"] == "chan1" for v in got)
    a = _add(env, "a")
    got = env.client.get(f"{A}/search", params={"q": "trains"}).json()
    assert all(v["container_id"] == _container(env, a) for v in got)
    looked = env.client.post(f"{A}/look", json={"url": "https://www.youtube.com/@trains/videos"}).json()
    assert looked["is_channel"] and looked["container_id"] == _container(env, a)


def test_looking_at_a_youtube_channel_the_library_does_not_have(env):
    env.fake.channel_videos = [("a", 60), ("b", 60), ("c", 60)]
    env.fake.channel_of.update({v: ("UCtrains", "Trains") for v in "abc"})  # an id as YouTube gives them
    known = env.client.get(f"{A}/youtube-channel/UCtrains").json()
    assert known["container_id"] is None and known["subscribed"] is False
    assert known["url"] == "https://www.youtube.com/channel/UCtrains"

    looks = []
    real = env.fake.look
    env.fake.look = lambda url, limit=200: (looks.append(url), real(url, limit))[1]
    page = env.client.get(f"{A}/youtube-channel/UCtrains/videos").json()
    assert looks == ["https://www.youtube.com/channel/UCtrains/videos"]
    assert page["title"] == "Trains" and page["container_id"] is None and page["channel_pic"] is True
    assert page["checked"] == 3 and page["in_library"] == 0 and page["more"] is False
    assert [(v["external_id"], v["state"]) for v in page["videos"]] == [("a", "missing"), ("b", "missing"), ("c", "missing")]
    assert page["videos"][0]["thumb_url"] == "https://i.ytimg.com/vi/a/mqdefault.jpg"
    # Looking added nothing.
    assert env.client.get(f"{A}/items").json() == [] and env.client.get(f"{A}/channels").json() == []

    # Add one: the channel is in the library now, and the answer says where its page is.
    item = _add(env, "a")
    cid = _container(env, item)
    assert env.client.get(f"{A}/youtube-channel/UCtrains").json()["container_id"] == cid
    # Both pages share one remembered list: neither asks YouTube again within the hour.
    again = env.client.get(f"{A}/youtube-channel/UCtrains/videos").json()
    assert again["container_id"] == cid and again["in_library"] == 1
    assert [v["external_id"] for v in again["videos"]] == ["b", "c"]
    tab = env.client.get(f"{A}/channels/{cid}/youtube").json()
    assert [v["external_id"] for v in tab["videos"]] == ["b", "c"]
    assert looks.count("https://www.youtube.com/channel/UCtrains/videos") == 1
    # Asked for on purpose, it is read again.
    env.client.get(f"{A}/youtube-channel/UCtrains/videos", params={"fresh": True})
    assert looks.count("https://www.youtube.com/channel/UCtrains/videos") == 2


def test_a_look_says_when_the_channel_is_subscribed_or_youtube_fails(env):
    env.client.post(f"{A}/subscribe", json={"url": "https://www.youtube.com/@trains"})
    known = env.client.get(f"{A}/youtube-channel/chan1").json()
    assert known["subscribed"] is True and known["container_id"] and known["title"] == "Trains"
    assert known["url"] == "https://www.youtube.com/@trains"  # the address it was subscribed by

    def refuse(url, limit=200):
        raise RuntimeError("HTTP Error 429")
    env.fake.look = refuse
    r = env.client.get(f"{A}/youtube-channel/chan9/videos")
    assert r.status_code == 502 and "Couldn't read the channel on YouTube" in r.json()["detail"]
    assert env.client.get(f"{A}/youtube-channel/chan9").json()["container_id"] is None  # this part never asks YouTube

    assert env.client.get(f"{A}/youtube-channel/no%20such%20id").status_code == 404
    stranger = TestClient(env.app)
    assert stranger.get(f"{A}/youtube-channel/chan1").status_code == 401
    assert stranger.get(f"{A}/youtube-channel/chan1/videos").status_code == 401


def test_parents_lists_carry_what_a_channel_link_needs(env):
    """Now playing, history, the week, Downloads and a video's page each name the channel well enough to link it."""
    sam = _profile(env)
    tv = env.pair()["client"]
    item = _add(env, "a")
    env.run_jobs()
    cid = _container(env, item)
    tv.post(f"{V}/play", json={"profile_id": sam, "item_id": item})
    tv.post(f"{V}/heartbeat", json={"profile_id": sam, "item_id": item, "position_s": 5})

    playing = env.client.get(f"{A}/kids").json()[0]["playing"]
    assert (playing["container_id"], playing["container_title"], playing["container_external_id"]) == (cid, "Trains", "chan1")
    play = env.client.get(f"{A}/history", params={"profile_id": sam}).json()["plays"][0]
    assert (play["channel_id"], play["channel"], play["container_external_id"], play["container_source"]) == (cid, "Trains", "chan1", "local")
    top = env.client.get(f"{A}/reports", params={"profile_id": sam}).json()["channels"][0]
    assert (top["id"], top["external_id"], top["source"]) == (cid, "chan1", "local")
    done = env.client.get(f"{A}/downloads/history").json()["rows"][0]
    assert (done["container_id"], done["channel"], done["container_external_id"], done["container_source"]) == (cid, "Trains", "chan1", "local")
    assert env.client.get(f"{A}/items/{item}/detail").json()["container_external_id"] == "chan1"
