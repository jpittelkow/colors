# 0048. Several downloads at once, one for each exit of the pool

- **Status:** Accepted (the owner asked for it on 2026-12-26 and chose the mockups as drawn the same day: start
  at 3, one download may use the home line, a card names the pool's exit)
- **Date:** 2026-12-26
- **Changes:** [ADR 0004](0004-download-with-ytdlp-queue-and-schedule.md) ("one download at a time") and its
  revision of 2026-12-07 (the pool as one more route). [ADR 0032](0032-background-jobs-and-activity.md) (the
  Downloads page) gains a line on each card.

## Context

Downloads run one at a time, with a wait between them (ADR 0004). Since 2026-12-07 a shared pool of VPN exits is one
of the routes, and the routes take turns. The pool has many exits, but colors uses one of them at a time: while a
video downloads over one exit, the others stand idle.

The owner, 2026-12-26: "multiple simultaneous downloads through any open exits, so 1 download per exit at a time,
multiple exits running at a time", and when YouTube refuses an exit "we just migrate the exit and keep going".

Two things make this safe to do:

- A download over the pool is already one job, and the pool keeps a job on one exit and one address. Two jobs can
  be given two exits.
- The pool spaces downloads out by itself: a limit on jobs per exit, and one job start per address every two
  minutes. So several downloads at once does not mean one address asked several times as fast.

What stands in the way is in colors: one worker thread, and one "route in use" for every YouTube call.

## Decision

- **A setting, "Downloads at once"**, on Settings › Download pool: 1 to 12, default 3. With 1, or with the pool off
  or not set up, downloads run one at a time as they do today.
- **At most one of them uses the house's own routes** (the home line and the tunnels). That one is the download
  there has always been: it takes turns over all the routes as today, the pool among them. The others go over the
  pool only, each as its own job; they never fall back to a house route.
- **One download for each exit.** The pool is set to allow one job per exit for YouTube (it allowed two). colors
  never chooses an exit: the pool does, and colors asks it which exit a job got so the page can say.
- **The wait between downloads counts for each one.** When a download ends, the next one in its place starts after
  the set wait (a third either side, as today). The pool's own gap for each address still holds on top.
- **A refusal stops one download, not the others.** That video goes back in the queue without using up a try, as
  today. colors reports the refusal; the pool rests that address and moves the exit to a new one. The next video
  starts on another exit. A refusal on a pool-only download does not rest or turn the house's routes. The whole
  queue takes a break only when there is no route left: every house route resting and nothing free in the pool
  (now or within a few minutes). That rule is unchanged.
- **Fewer exits free than downloads asked for:** the rest wait, and the Downloads page says why and until when.
  colors asks the pool at most every 30 seconds, as today. A download that waits for the pool takes no video out
  of the queue while it waits.
- **A change of the number needs no restart.** More downloads start within seconds; fewer, once the ones in
  progress finish. At a start they begin ten seconds apart.
- **Pause, Stop, a full library and a restart** work as today, for every running download: Pause starts nothing
  new, Stop ends the one it is pressed on, a restart puts the running ones back in the queue.
- **The Downloads page shows a card for each running download, with its route**: "Pool, exit …", "Home line", or
  a tunnel by its name. colors asks the pool which exit a job got once the download is under way. On a computer
  the cards sit side by side. The activity pill counts them.
- A search, a look at a link and the cookies check are unchanged: they are not jobs and take no place.

## Consequences

- A backlog goes about as many times faster as there are downloads at once, while the pool has exits free.
- More addresses are in use in a day, so more of them will be refused in a day, and the pool will move more exits.
  The pool caps its moves; at the cap it stops moving and says so on its own page.
- Several videos are joined and have their volume measured at the same time (ADR 0041): more processor and disk
  use while a backlog runs.
- A cookies file, when one is in use, is sent from several addresses at once. If YouTube takes that badly, the
  file is refused and colors stops using it (ADR 0004); the setting then goes back to 1 by hand.
- The route becomes a property of a download instead of the whole downloader. That touches the code that rests and
  rotates routes, which has been changed often; it needs tests for two downloads ending at the same moment.
- One more number on a settings screen, and one more line on each download card.

## Alternatives

- **Keep one at a time and shorten the wait.** The wait is already short; the time goes on the download itself.
- **Several downloads on one exit.** Faster still, but one address then carries several at once, which is what
  YouTube refuses.
- **The pool only, no house routes.** ADR 0004 leaves that for later; this change does not need it.
- **A number for each route.** More to set and to explain than one number with a plain rule.

## Where it lives

- `server/app/downloads/jobs.py`: `Worker` keeps as many lines (`_Line`) as the number set; line 0 is the old
  worker, the others call `run_one(..., route="pool")`. `_claim` takes a job only if it is still queued, so two
  lines never take the same video. `at_once`, `waiting_for_pool`.
- `server/app/downloads/ytdlp.py`: `download(..., route="pool")` is a pool-only download; `refused_over_pool`
  answers "is there anywhere left to go" without touching the route in use.
- `server/app/downloads/pool.py`: the setting `pool_at_once` (`at_once`), `Pool.job_exit`.
- `server/app/api/download_pool.py` (`POST /download-pool/at-once`), `server/app/api/downloads.py` (`route`,
  `exit`, `at_once`, `pool_wait`), `server/app/static/admin/app.js` and `app.css`.
- Tests: `server/tests/test_downloads_at_once.py`.
- The pool's side, set on the pool's own Sites page: one job per exit for YouTube.
- Mockups: [docs/design/mockups/downloads-at-once](../design/mockups/downloads-at-once/), listed in
  [docs/design/mockups.md](../design/mockups.md).
