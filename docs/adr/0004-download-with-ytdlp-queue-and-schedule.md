# 0004. Download with yt-dlp: a queue, a schedule and rules per channel

- **Status:** Accepted
- **Date:** 2026-11-22

## Context

Content comes from YouTube as single videos, playlists and channels. YouTube changes often, downloads fail, and a
channel can have thousands of uploads we do not want.

## Decision

- yt-dlp is used as a Python library, pinned in the image and updatable from the admin page without a rebuild.
- **Search** uses yt-dlp's own search (no YouTube API key). **Add by URL** accepts any video, playlist, channel or
  Short and works out which it is.
- A **subscription** has rules: all uploads, new uploads only, last N, title must or must not match, skip Shorts, skip
  live streams, minimum and maximum length, quality cap.
- Every download is a row in a `jobs` table: queued, running, done, failed, with progress, log and retry. One download
  at a time by default, with a delay between them; both are settings.
- A scheduler checks each subscription on its own interval.
- A first import of a big channel is paced: a daily cap on downloads per subscription and a pause when YouTube starts
  answering with bot checks, so the home address is not throttled.
- A cookies file is supported, from a **throwaway Google account only**, never a family account: an account used this
  way can be flagged. When several downloads in a row fail with the same error, the server raises an alert
  ([ADR 0023](0023-one-docker-container-and-alerts.md)) instead of retrying forever.
  Since 2026-12-06 it is added on the parents' page (Settings › YouTube sign-in), not by copying a file into `/data`:
  the server checks a new file with YouTube before using it (a refused file changes nothing), checks the file in use
  once a day and stops using it when YouTube refuses it (the Settings row and the Home Assistant status field
  `youtube_cookies` then read "Not accepted"), never shows its contents, and Remove deletes it.
- A video already in the library is never downloaded twice (keyed on the YouTube video id).
- Downloading a video does **not** make it visible to a child. Approval is separate
  ([ADR 0009](0009-nothing-is-shown-unless-approved.md)).
- Ways in besides the admin page: a phone share target and a browser bookmarklet, both calling the same "add by URL"
  endpoint, and one-off imports (a YouTube account's history or likes export, starter packs).

## Consequences

- No API key or Google account is needed to search and download.
- yt-dlp will break from time to time. The update button and the alert are how we live with that.
- Downloading breaks YouTube's terms of service. This is a private, home-only library
  ([ADR 0002](0002-scope-home-only-android-tv-first.md)).
- Sequential downloads are slow for a big first import.

## Alternatives

YouTube Data API for search: needs a key and quota, and still needs yt-dlp to download. Streaming through yt-dlp
without saving: fragile, needs internet, and videos vanish when YouTube removes them.

## Where it lives

`server/app/downloads/` (`search.py`, `jobs.py`, `subscriptions.py`, `scheduler.py`, `ytdlp_update.py`).

## Revision 2026-11-24: a break when YouTube says "not a bot"

The 6-hourly retry put 287 failed downloads back at once; the queue ran them back to back and YouTube answered
"Sign in to confirm you're not a bot" to every one, so 377 failed in two hours, each tried three times.

- That answer (and HTTP 429) is not the video's fault: the download goes back in the queue without using a try, and
  the whole queue takes a break: 1 hour, 3 hours if it happens again within a day, then 6 hours. A download that
  works ends the streak (`server/app/downloads/pacing.py`).
- During a break nothing downloads and the 6-hourly retry waits. The activity data says until when; a parent can end
  the break early (`POST /api/admin/youtube-break/end`).
- 15 seconds between downloads, so a long queue is not one long burst.
- The same day: a **PO token helper** (bgutil, its own container) and its yt-dlp plugin, set by `KIDTUBE_POT_URL`,
  so YouTube gets the proof-of-origin tokens it now expects. The break stays as the fallback. A cookies file from a
  spare Google account was the alternative: more reliable, but it puts an account at risk.
- Also the same day: **yt-dlp updates from the page, without a new image** ("Update yt-dlp" on the Jobs page when the
  daily check finds a newer one). It is installed into `<data>/pylib` (only yt-dlp and the yt-dlp-ejs it pins) and
  loaded in place, no restart; at startup that copy is used only while it is newer than the image's
  (`server/app/downloads/ytdlp_update.py`).

## Revision 2026-12-05: the other address, and a slower queue

Nothing downloaded from 2026-11-26 to 2026-12-05. YouTube answered "not a bot" to every video from the home IPv4
address, on every yt-dlp client and with the newest yt-dlp; the break ran out every 6 hours, the first video was
refused, and the next break began (37 in a row, 431 videos waiting). The same videos came down over IPv6 the whole
time. The container was on Docker's bridge network, which had no IPv6, and yt-dlp picks IPv4 by itself wherever
both exist.

- YouTube refuses an address, not a machine. On "not a bot" the downloader moves to the other kind of address (IPv4
  or IPv6) when the machine has it, and only takes a break when that one is refused too. The one that works is
  kept in the `yt_address` setting and used for every YouTube call (`YtDlp.switch_address`,
  `server/app/downloads/ytdlp.py`).
- The container needs IPv6 for this: host networking on Unraid ([deploy runbook](../runbooks/deploy.md)).
- 45 to 90 seconds between downloads, a different wait each time, in place of a flat 15. The 773 downloads of
  2026-11-24 are the likely reason the address was refused for so long.
- Not done: the PO token helper still sits on the bridge network and cannot make tokens for IPv6. Downloads over
  IPv6 work without them today.
- Telling a parent when nothing has downloaded for a day: built the same day, see the 2026-12-05 revision of
  [ADR 0023](0023-one-docker-container-and-alerts.md).

## Revision 2026-12-05, afternoon: routes that take turns, and a correction

The revision above is wrong about IPv6. The host has no IPv6 from the house: its only IPv6 route goes through a
WireGuard tunnel to a VPN provider that happened to be running for another container. So the downloads that
morning left from the VPN's address, not from home. About 50 videos came down in 78 minutes and then YouTube
refused that address too.

- A **route** is a name and the local address to send from. `ipv4` and `ipv6` are always there; more come from
  `KIDTUBE_ROUTES`, e.g. `miami=172.31.204.1,sweden=172.31.203.1`. On Unraid each VPN tunnel that is set up for
  Docker has a bridge network, and whatever the host sends from that bridge's own address leaves through the
  tunnel. So the server stays on the host's network and still reaches every tunnel
  ([deploy runbook](../runbooks/deploy.md)).
- The container is not moved onto a tunnel's network. The TVs would then lose the server whenever the tunnel is
  down.
- Downloads take turns: after each one that works, the next leaves by the next route. No single address carries the
  whole queue.
- A refused route rests for 6 hours (it was 30 minutes) and the queue goes on over the others. Only when every route
  is resting does the queue take a break. A route whose tunnel is down, or whose address the machine lacks, is
  skipped.
- The rests are kept in the database (the `yt_refused` setting: each route and when YouTube refused it) and read
  when the server starts (added 2026-12-08). They were only in memory: a deploy 40 minutes after YouTube refused the
  home line and IPv6 sent the next two downloads over both again, and both were refused again.
- 2 to 4 minutes between downloads, in place of 45 to 90 seconds. A backlog of 400 takes about a day. New videos
  are a handful a day, so they do not wait.
- Not done: PO tokens over a named route. The plugin hands the helper the address to send from, and the helper, on
  Docker's bridge network, does not have it ("bind EADDRNOTAVAIL" in its log). Downloads go on without tokens. The
  helper would need the host's network too.
- Not tried: a signed-in cookies file. It is what YouTube's message asks for, and it puts the account at risk.

## Revision 2026-12-07: a pool of VPN exits as one more route

Each tunnel route is one address. When YouTube refuses it, it rests for 6 hours, and a handful of routes runs out.
The owner now runs a shared pool of VPN exits: an HTTP proxy in front of many tunnels, which chooses an exit for each
job and rests one address for one site when told it was refused. colors uses it as **one more route**, beside the
others. Its own rotation and rests stay in charge.

- **Set up on the parents' page**, Settings › Download pool: the proxy address, the pool's page address, the app's
  name and its key. The key is checked with the pool before it is saved, and the page shows only its last four
  characters. The pool can be switched off or forgotten there. `KIDTUBE_POOL_PROXY`, `KIDTUBE_POOL_API`,
  `KIDTUBE_POOL_APP` and `KIDTUBE_POOL_KEY` can fill it in on a first start; after that, only the page changes it.
- **The pool takes its turn after the other routes.** Its route is named `pool`.
- **One download over the pool is one job.** The proxy username is `<app>.job-<id>.for-youtube`, so every request
  of a download leaves by one exit and one address. YouTube's video addresses are tied to the address that asked
  for them, so a new exit per request would break downloads. The PO token plugin hands the helper the same proxy
  address, so the helper's requests use the same exit. That fixes the "not done" above, for this route only.
- **A search, a look at a link or a channel and a cookies check are not jobs** (changed 2026-12-08; they were, and
  ended their job with no report). Their username is `<app>.rotate.for-youtube`: the pool chooses an exit for each
  connection, never an address resting for YouTube. The pool's `youtube` site lets an address start one job every
  two minutes, to space out downloads, and every lookup counted as a start. Adding a video is two lookups (the
  video, then its channel's picture), so with nine exits a parent could add four videos before the pool answered
  503. colors then left the pool alone for a minute, and every add in that minute failed with "The download pool
  has no exit free just now". A look at a video makes two connections (the page, a stream manifest) and they may
  leave by two exits; it reads the same facts.
- **After a download colors reports** "fine", or "refused" with YouTube's words. A refusal makes the pool rest that one
  address for YouTube. colors does **not** rest the pool route as it rests a tunnel: its other exits go on, and its
  turn comes round again.
  If every other route is resting when YouTube refuses an address of the pool's, colors asks the pool again and stays
  on it while it has an exit free for YouTube; only when it has none is it a break (added 2026-12-07, after a break
  was called with eight exits free).
- **When the pool has nothing free for YouTube**, it is skipped until the time it gives. colors asks it at most every
  30 seconds. When the pool's proxy refuses or cannot be reached, the download goes back in the queue without using
  up a try and the next route takes it. After a wrong key (407) the pool is left alone for 15 minutes; after
  anything else, one minute.
- **The next route is never one YouTube refused lately** (added 2026-12-07, after one failed exit sent downloads to
  the home address YouTube had refused an hour before, and that refusal called a break with exits free). A 502 from
  the pool means one connection's exit failed: colors stays on the pool and rests nothing. With every other route
  resting, colors waits for the pool (the download goes back in the queue for 30 seconds) rather than send a call
  out over a refused address; and a refusal anywhere goes back to the pool, not to a break, when the pool is free
  again within five minutes.
- The key never appears in an error the page shows: an error text that quotes the proxy address has the key taken
  out.
- Later, once this has held up: the pool as the only route, and the tunnel routes removed. That is a decision of its
  own.

## Revision 2026-12-26: several downloads at once

"One download at a time" holds without a pool. With a pool in use, several run at once, one for each exit: see
[ADR 0048](0048-several-downloads-at-once-one-per-pool-exit.md).
