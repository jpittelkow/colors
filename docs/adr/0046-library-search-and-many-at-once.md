# 0046. The Library: search in place, change many at once, hold back one video

- **Status:** Accepted (owner, 2026-12-07: "build as drawn")
- **Date:** 2026-12-07

## Context

The library grew past what a parent can scroll. The only way to find a video already in it was the combined search
(your library, Plex and YouTube), which shows 12 library hits and nothing to do with them. Who can see a video was
set one video or one channel at a time. And a video that a boy got through its channel could not be taken from him
at all: the chip was greyed, "set on the channel". [ADR 0010](0010-profiles-and-who-can-see-what.md) already said a
channel covers its videos "unless an item says otherwise", but nothing could say otherwise.

## Decision

- **Still one search box** ([ADR 0037](0037-navigation-by-what-a-parent-does.md)). In the Library, typing narrows what
  is on the page: channels by name, videos by title, channel name or tag. Every word must be found somewhere. Enter
  still runs the combined search, and a link under the count leads there too. While words are typed, Channels and
  Videos each say how many they hold, and an empty view says where the words do match (the other view, or under
  Everyone). A pasted link is not treated as words.
- **"Nobody yet"** joins Everyone and the boys' names: what is approved but no profile can see.
- **Select** turns the cards into things to pick. A bar takes the place of the bottom bar, with one chip per profile:
  on (all of them), off (none), or part ("Alex · 2 of 6"). A tap gives everything picked to that profile; a tap on a
  chip that is on takes it away. "Select all" takes every match, not only the page on show. A selection is of videos
  or of channels, never both.
- **Each change is one request and one transaction**: all of it happens or none of it. The answer carries what was
  there before, and the toast's Undo sends that back to put it exactly as it was.
- **Held back.** Taking a video from a profile that has its whole channel adds a row to `held_back`: this channel,
  but not this video. It is one more step of the visibility pipeline
  ([ADR 0022](0022-one-visibility-pipeline-for-rules.md)), right after "assigned", so every list and every play
  request obeys it, and "why can't he see this?" names it.
  - Give a video: the hold ends; he gets it by name unless his channel already covers it.
  - Take a video: his by-name row goes; if his channel covers it, it is held back instead.
  - Give a channel: holds stay. A parent held those videos back on purpose.
  - Take a channel: all of it goes, his by-name videos in it and his holds too. Given again later, he gets the whole
    channel.
- The video page shows every profile as a chip that can be tapped, with a line under them when the video is held
  back. The channel page says how many videos are held back from whom, with "Give them back".

## Consequences

- "Who can see this video" has one definition, `pipeline.sees()`, used by the parents' lists, the unwatched report,
  the keep rule and the TV. A hold is not a new place for a rule to be forgotten.
- A new video in a channel is seen by everyone who has the channel. Holds are per video, so nothing new is held back
  by itself.
- Undo only reaches the videos and channels the change named, whatever the request claims was there before.
- Selecting everything is capped at 20,000 videos in one go.
- The Library keeps its selection while the words or the who-filter change, so a parent can gather from several
  searches. The bar always says how many are picked; Done drops the selection.

## Alternatives

A second search box only for the library: two boxes to choose between, against ADR 0037. Taking the whole channel
away and giving back the other videos by name: new videos would stop arriving for that boy. A "hidden for" list on
the video without a pipeline step: one more place every list would have to remember. Checkboxes that are always
there: clutter on a screen that is mostly for looking.

## Where it lives

`server/migrations/0011_held_back.sql`, `server/app/rules/pipeline.py` (the `held_back` step, `sees()`),
`server/app/rules/assign.py` (give, take, before, restore), `server/app/api/admin.py` (`GET /items` with `q`,
`nobody`, `light`, `total`; `POST /assign/bulk`, `POST /assign/restore`), `server/app/api/manage.py` (held-back
videos on the channel and video answers), `server/app/static/admin/app.js` and `app.css` (the Library, the bar, the
video and channel pages), `server/tests/test_bulk_assign.py`. Mockups:
`docs/design/mockups/library-search-bulk-assign/`. Amends ADR 0010 (an item can now say otherwise). Related: ADR
0022, 0031, 0037, 0042.
