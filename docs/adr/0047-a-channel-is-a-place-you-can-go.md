# 0047. A channel is a place you can go: from the TV, and from every channel name on the parents' page

- **Status:** Accepted (owner, 2026-12-08: "Build as drawn")
- **Date:** 2026-12-08

## Context

The owner, 2026-12-08: "we need to do more with channels. including going to a channel from the tv app, and clicking
on channels in search results and other parts of the parents app".

**On the TV** a channel has a page, but there are only two ways to it: the Channels page in the menu, and a "More"
pill at the end of a Home row, which only shows when the row holds 30 videos. A boy watching a video he likes cannot
go to its channel. The channel page itself is blank while it loads and goes back by itself when anything is wrong.
Home's rows are named in words, which the boys cannot read ([ADR 0016](0016-match-the-youtube-kids-look.md)).

**On the parents' page** a channel is named in many places and is a link in only some of them. Approve, Not watched
lately, the channel cards and the name on a video's page open the channel. YouTube search results, the Library's
videos, Downloads and a boy's page show the name as plain words. A YouTube channel that is not in the library can
only be opened as the Subscribe form: there is no way to look through its videos first, or to add two of them
without subscribing, short of pasting its address into the search box.

## Decision

### What "more with channels" covers

1. Three new ways to a channel on the TV, and a channel page that says what it is doing.
2. On the parents' page, one rule: **a channel's name or picture is a link wherever it shows.**
3. A page to look at a YouTube channel that is not in the library, with the Add and Subscribe that exist today.

### The TV

- **In the player** the channel is a button at the right of the controls: its round picture and its name. OK opens
  the channel page. The page takes the player's place, as picking another video from the controls does, so Back from
  the channel goes to where he was before the video. The video he left is the one in focus, with its red line, and
  OK carries on from where he was.
- **On Home** a channel's row has the channel's picture in front of its name, and the row ends with the channel
  itself as a card the size of a video card (reference.md, Channel card). It takes the place of the "More" pill.
- **In Search** channels whose names match show first, as circles like the Channels page, then the videos.
- **The channel page** gets the channel's picture next to its name; grey shapes of cards while it loads; a few words
  and a Back button when there is nothing to watch; "Try again" and "Back" when the server did not answer. When
  there is nothing because his time is up, the time-up screen shows instead, as it does from Home; when a page he
  is looking at empties, he goes back, as before.
- **The server still decides** ([ADR 0009](0009-nothing-is-shown-unless-approved.md),
  [0010](0010-profiles-and-who-can-see-what.md), [0022](0022-one-visibility-pipeline-for-rules.md)). The TV shows a
  channel only when the server names it, and the server names it only when this profile may watch something in it
  right now: the same lists, through the same pipeline, with "last one" and the time left applied as today. A
  channel he may not see answers "not found" as before, and the TV then shows the empty screen without the
  channel's name. The TV keeps no list of its own.

### The parents' page

- **One link, drawn one way**: a small round picture and the name, in bold grey, underlined when pointed at. One
  helper draws it and decides where it leads:
  - a channel in the library opens its page as built (`#channel/<id>`);
  - a YouTube channel not in the library opens the look page (`#channel/yt/<its YouTube id>`).
- **The look page**: the channel's picture and name, a line of what it says about itself, Subscribe (the form as
  built), Open on YouTube, the "Add for" names, and its newest 60 videos with Add on each; "Show 60 more" and "Load
  everything" as on a library channel's "Not in library" tab. Add is the Add that exists. After the first Add the
  channel is in the library, and the page says so with a link to its page. An address for a channel that is already
  in the library goes straight to that page.
- **Its states**: the head shows at once when the name is already known from the link that was tapped, with
  Subscribe and Open on YouTube working; grey cards and "Reading the channel on YouTube…" while the list is read; "No
  videos to show" when YouTube lists none; "YouTube didn't answer" with Try again when the lookup fails.
- **Where the link goes in**: YouTube search results (each video's channel, and the strip of channels, which today
  opens Subscribe directly), your own library's results on the Search page, the Library's videos, Downloads (now,
  up next, history), a boy's page (now playing, history, and the real picture on "Most watched"), the picture on a
  video's page, and channel ideas from the AI.
- A card that was one link becomes two: the picture and title open the video, the channel opens the channel.
- **On the server** the listing behind "Not in library" is asked by YouTube channel id instead of by a library
  channel, so both pages share it: the same hour-long memory, the same lookups over the download pool that do not
  count as jobs ([ADR 0004](0004-download-with-ytdlp-queue-and-schedule.md)).

### What it leaves out

- From the TV: subscribing to or asking for a channel; a channel's banner or description; a channel button on the
  screen between videos ([ADR 0044](0044-a-screen-between-videos.md)); new spoken lines.
- From the parents' page: the Import review rows (a tap there chooses the row), the activity pill, Plex browse. No
  new place in the navigation ([ADR 0037](0037-navigation-by-what-a-parent-does.md)). The library channel page
  itself stays as built. No search for channels by name on YouTube.

### To decide at review

1. From the player, the channel page **takes the video's place** (drawn), or opens **on top** of it so Back returns
   into the video.
2. Every channel row on Home ends with the channel's card (drawn), or only rows that hold more than fit.

## Consequences

- The player's controls have one more stop: Right from play/pause reaches the channel.
- With the page taking the video's place, a press on the channel by accident is undone with OK, not Back.
- A Home row is one press longer at its end, for every channel.
- After a spoken search, the focus lands on a channel when one matches, not on the first video.
- Looking at a channel on YouTube costs lookups over the pool (about two per 60 videos) and is remembered for an
  hour, so going back and forth between a search and a channel does not ask YouTube again.
- Two links in one card are smaller targets than one. The channel link is at least 24 px tall, and the picture and
  title stay the large target.
- Every list the TV gets still comes from the pipeline; the guard test covers the new fields.

## Alternatives

A long press on a video card to open its channel: nothing on screen says it is there, and a two-year-old holds
buttons down. A second focus stop under every card for its channel: twice the presses to move between rows. The
channel card first in its row: the first thing in focus should be something to watch. Leaving search results
opening Subscribe directly: a parent has to decide to subscribe before seeing what the channel holds. Opening
YouTube itself for a channel not in the library: it leaves the page, and nothing can be added from there.

## Where it lives

Server: `server/app/api/tv.py` (`/home`, `/container`, `/search` and `/play` name the channel and its picture),
`server/app/api/manage.py` (the YouTube listing by channel id; the parents' lists carry what a channel link needs),
`server/app/api/admin.py` (search results say when a channel is in the library) and `server/app/api/downloads.py`
(a download's row carries its channel). Parents' page: `server/app/static/admin/app.js` and `app.css` (the channel
link and the look page). TV, under `tv/app/src/main/java/app/colors/tv/`: `data/Api.kt`, `ui/Player.kt` (the
channel button), `ui/Screens.kt` (Home's rows, the channel page), `ui/Menu.kt` (Search), `ui/Parts.kt` (the
channel's picture, button, card and circle), `ui/Return.kt` and `ui/GridReturn.kt` (where the focus lands).
Tests: `server/tests/test_channels_everywhere.py` and the TV's `ReturnTest.kt`. Mockups: `docs/design/mockups/channels/`
(canvas: https://claude.ai/artifact/Ew7pCi36NtNPmutcQXG1QB). Uses the design systems of
[ADR 0045](0045-one-design-system-per-screen.md); nothing new. Related: ADR 0016, 0030, 0031, 0037.
