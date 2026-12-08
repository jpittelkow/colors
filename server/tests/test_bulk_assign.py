"""Searching the library, giving and taking away many at once, and videos held back from one boy (ADR 0046)."""
from __future__ import annotations

V = "/api/tv/v1"
A = "/api/admin"


def _profile(env, name="Sam") -> int:
    return env.client.post(f"{A}/profiles", json={"name": name}).json()["id"]


def _add(env, vid, **kw) -> int:
    r = env.client.post(f"{A}/add", json={"urls": [f"https://example.test/watch?v={vid}"], "approve": True, **kw}).json()
    return (r["added"] or r["already_in_library"])[0]


def _channel_of(env, item: int) -> int:
    return env.client.get(f"{A}/items/{item}/detail").json()["container_id"]


def _on_tv(tv, profile: int) -> set[int]:
    rows = tv.get(f"{V}/home", params={"profile_id": profile}).json()["rows"]
    return {c["id"] for r in rows for c in r["cards"] if isinstance(c["id"], int)}


def _bulk(env, profile, on, items=(), channels=()) -> dict:
    r = env.client.post(f"{A}/assign/bulk", json={"profile_id": profile, "on": on, "item_ids": list(items),
                                                  "container_ids": list(channels)})
    assert r.status_code == 200, r.text
    return r.json()


def _who(env, item: int) -> list[int]:
    return next(x for x in env.client.get(f"{A}/items", params={"limit": 1000}).json() if x["id"] == item)["profile_ids"]


def _library(env):
    """Two channels: Trains (a, b, c) and Diggers (d). Nobody is assigned anything yet."""
    env.fake.channel_of["d"] = ("chan2", "Diggers")
    ids = {v: _add(env, v, profile_ids=[]) for v in "abcd"}
    env.run_jobs()
    return ids, _channel_of(env, ids["a"]), _channel_of(env, ids["d"])


def test_search_takes_words_from_titles_channels_and_tags(env):
    ids, trains, diggers = _library(env)
    find = lambda q, **kw: {x["id"] for x in env.client.get(f"{A}/items", params={"q": q, **kw}).json()}
    assert find("trains") == {ids["a"], ids["b"], ids["c"]}  # the channel's name
    assert find("video") == set(ids.values())  # a word of the title
    assert find("diggers video") == {ids["d"]}  # one word from the channel, one from the title
    assert find("trains video b") == {ids["b"]}  # every word must be somewhere
    assert find("TRAINS") == find("trains")
    assert find("song") == set()
    env.client.post(f"{A}/tag", json={"target_type": "item", "target_id": ids["a"], "tag": "Song"})
    env.client.post(f"{A}/tag", json={"target_type": "container", "target_id": diggers, "tag": "songs"})
    assert find("song") == {ids["a"], ids["d"]}  # a video's tag, and a channel's
    assert find("100%") == set() and find("_") == set()  # LIKE's wildcards are plain characters here
    assert find("") == set(ids.values())


def test_filter_by_who_and_nobody_and_the_light_listing(env):
    sam, alex = _profile(env, "Sam"), _profile(env, "Alex")
    ids, trains, diggers = _library(env)
    _bulk(env, sam, True, channels=[trains])
    _bulk(env, alex, True, items=[ids["a"]])
    got = lambda **kw: {x["id"] for x in env.client.get(f"{A}/items", params=kw).json()}
    assert got(profile_id=sam) == {ids["a"], ids["b"], ids["c"]}
    assert got(profile_id=alex) == {ids["a"]}
    assert got(nobody=True) == {ids["d"]}
    light = env.client.get(f"{A}/items", params={"light": True, "q": "trains", "limit": 1}).json()
    assert light["total"] == 3 and len(light["items"]) == 3  # every match, whatever the page size
    assert {x["id"]: x["profile_ids"] for x in light["items"]}[ids["a"]] == sorted([sam, alex])
    assert set(light["items"][0]) == {"id", "profile_ids"}


def test_a_video_taken_from_a_boy_with_its_channel_is_held_back(env):
    sam, alex = _profile(env, "Sam"), _profile(env, "Alex")
    ids, trains, _ = _library(env)
    tv = env.pair()["client"]
    _bulk(env, sam, True, channels=[trains])
    _bulk(env, alex, True, channels=[trains])
    assert _on_tv(tv, sam) == {ids["a"], ids["b"], ids["c"]}

    _bulk(env, sam, False, items=[ids["b"]])
    assert _on_tv(tv, sam) == {ids["a"], ids["c"]}  # the rest of the channel stays
    assert _on_tv(tv, alex) == {ids["a"], ids["b"], ids["c"]}  # his brother is not touched
    assert tv.post(f"{V}/play", json={"profile_id": sam, "item_id": ids["b"]}).status_code != 200
    why = env.client.get(f"{A}/why", params={"profile_id": sam, "item_id": ids["b"]}).json()
    assert [s["step"] for s in why if not s["ok"]] == ["held_back"]
    detail = env.client.get(f"{A}/items/{ids['b']}/detail").json()
    assert detail["held_back_ids"] == [sam] and detail["channel_profile_ids"] == sorted([sam, alex])
    assert _who(env, ids["b"]) == [alex]
    assert env.client.get(f"{A}/channels/{trains}").json()["held_back"] == [{"profile_id": sam, "item_ids": [ids["b"]]}]
    assert {x["id"] for x in env.client.get(f"{A}/items", params={"profile_id": sam}).json()} == {ids["a"], ids["c"]}

    _bulk(env, sam, True, items=[ids["b"]])  # giving it back ends the hold; no row of his own is needed
    assert _on_tv(tv, sam) == {ids["a"], ids["b"], ids["c"]}
    detail = env.client.get(f"{A}/items/{ids['b']}/detail").json()
    assert detail["held_back_ids"] == [] and detail["item_profile_ids"] == []


def test_videos_by_name_are_given_and_taken_without_a_hold(env):
    sam = _profile(env, "Sam")
    ids, _, _ = _library(env)
    tv = env.pair()["client"]
    _bulk(env, sam, True, items=[ids["a"], ids["d"]])
    assert _on_tv(tv, sam) == {ids["a"], ids["d"]}
    _bulk(env, sam, True, items=[ids["a"], ids["d"]])  # twice is the same as once
    _bulk(env, sam, False, items=[ids["a"]])
    assert _on_tv(tv, sam) == {ids["d"]}
    assert env.client.get(f"{A}/items/{ids['a']}/detail").json()["held_back_ids"] == []  # nothing to hold back from


def test_taking_a_channel_away_takes_all_of_it(env):
    sam = _profile(env, "Sam")
    ids, trains, diggers = _library(env)
    tv = env.pair()["client"]
    _bulk(env, sam, True, items=[ids["a"]])  # one video by name
    _bulk(env, sam, True, channels=[trains, diggers])
    _bulk(env, sam, False, items=[ids["c"]])  # one held back
    assert _on_tv(tv, sam) == {ids["a"], ids["b"], ids["d"]}

    _bulk(env, sam, False, channels=[trains])
    assert _on_tv(tv, sam) == {ids["d"]}  # not even the video he had by name
    chan = env.client.get(f"{A}/channels/{trains}").json()
    assert chan["profile_ids"] == [] and chan["held_back"] == []
    _bulk(env, sam, True, channels=[trains])  # given again: the whole channel, the old hold is gone
    assert _on_tv(tv, sam) == set(ids.values())


def test_undo_puts_back_exactly_what_was_there(env):
    sam = _profile(env, "Sam")
    ids, trains, diggers = _library(env)
    tv = env.pair()["client"]
    _bulk(env, sam, True, items=[ids["a"]])
    _bulk(env, sam, True, channels=[trains])
    _bulk(env, sam, False, items=[ids["c"]])
    before = _on_tv(tv, sam)
    assert before == {ids["a"], ids["b"]}

    def undo(change: dict, **named):
        body = {"profile_id": sam, "item_ids": [], "container_ids": [], "before": change["before"], **named}
        assert env.client.post(f"{A}/assign/restore", json=body).status_code == 200

    took = _bulk(env, sam, False, channels=[trains])
    assert _on_tv(tv, sam) == set()
    undo(took, container_ids=[trains])
    assert _on_tv(tv, sam) == before
    detail = env.client.get(f"{A}/items/{ids['a']}/detail").json()
    assert detail["item_profile_ids"] == [sam]  # his by name again, as before
    assert env.client.get(f"{A}/items/{ids['c']}/detail").json()["held_back_ids"] == [sam]

    gave = _bulk(env, sam, True, items=list(ids.values()))  # all four: ends the hold, adds the digger
    assert _on_tv(tv, sam) == set(ids.values())
    undo(gave, item_ids=list(ids.values()))
    assert _on_tv(tv, sam) == before

    # An undo only reaches the videos and channels it names, whatever its "before" lists.
    undo({"before": {"containers": [diggers], "items": [ids["d"]], "held": [ids["a"]]}}, item_ids=[ids["b"]])
    assert _on_tv(tv, sam) == before


def test_unticking_a_boy_on_the_channel_page_ends_his_holds(env):
    sam, alex = _profile(env, "Sam"), _profile(env, "Alex")
    ids, trains, _ = _library(env)
    tv = env.pair()["client"]
    env.client.patch(f"{A}/channels/{trains}", json={"profile_ids": [sam, alex]})
    _bulk(env, sam, False, items=[ids["b"]])
    _bulk(env, alex, False, items=[ids["c"]])
    env.client.patch(f"{A}/channels/{trains}", json={"profile_ids": [alex]})
    assert env.client.get(f"{A}/channels/{trains}").json()["held_back"] == [{"profile_id": alex, "item_ids": [ids["c"]]}]
    env.client.patch(f"{A}/channels/{trains}", json={"profile_ids": [sam, alex]})
    assert _on_tv(tv, sam) == {ids["a"], ids["b"], ids["c"]}  # ticked again: he has all of it
    assert _on_tv(tv, alex) == {ids["a"], ids["b"]}


def test_bulk_needs_a_real_profile_and_a_selection(env):
    sam = _profile(env, "Sam")
    ids, trains, _ = _library(env)
    post = lambda body: env.client.post(f"{A}/assign/bulk", json=body).status_code
    assert post({"profile_id": sam, "on": True}) == 422
    assert post({"profile_id": 999, "on": True, "item_ids": [ids["a"]]}) == 404
    assert post({"profile_id": sam, "on": True, "item_ids": [ids["a"], 123456], "container_ids": [654321]}) == 200
    assert _who(env, ids["a"]) == [sam]  # ids that are gone are skipped, the rest go through


def test_many_at_once(env):
    sam = _profile(env, "Sam")
    env.fake.channel_of.update({f"m{n}": (f"chan{n % 7}", f"Channel {n % 7}") for n in range(1200)})
    with env.db.conn() as c:  # straight into the table: 1,200 downloads are not what is being tested
        cid = c.execute("INSERT INTO containers (source, kind, external_id, title, added_at) "
                        "VALUES ('local', 'channel', 'big', 'Big', 0)").lastrowid
        c.executemany("INSERT INTO items (container_id, external_id, title, status, approval, added_at) "
                      "VALUES (?, ?, ?, 'ready', 'approved', 0)", [(cid, f"m{n}", f"Many {n}") for n in range(1200)])
    every = [x["id"] for x in env.client.get(f"{A}/items", params={"light": True, "q": "many"}).json()["items"]]
    assert len(every) == 1200
    _bulk(env, sam, True, items=every)
    assert len(env.client.get(f"{A}/items", params={"light": True, "profile_id": sam}).json()["items"]) == 1200
    took = _bulk(env, sam, False, items=every[:700])
    assert len(env.client.get(f"{A}/items", params={"light": True, "profile_id": sam}).json()["items"]) == 500
    assert len(took["before"]["items"]) == 700
