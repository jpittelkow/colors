# 0023. Run as one Docker container on the home server, with alerts

- **Status:** Accepted
- **Date:** 2026-11-22

## Context

The household's services run as containers on the Unraid home server, deployed with a script, watched by Uptime
Kuma, with Telegram for alerts. The HA box has no room for this.

## Decision

- One Docker image for the server, run as a compose stack on the home server, deployed with `bash scripts/deploy.sh` like the
  other home projects.
- Volumes: appdata (database, settings, cookies file, yt-dlp updates, the TV app's APK) and the media library share.
  Exact paths and the port are chosen at first deploy, after checking what is free, and written into the runbook, not
  into this ADR.
- The container runs on CPU. Passing in the iGPU is optional and off by default
  ([ADR 0005](0005-files-on-disk-layout-format-retention.md)).
- A `/healthz` endpoint for Uptime Kuma.
- **Alerts** go out through one notifier (Telegram first): repeated download failures, low disk or size cap reached,
  Plex or Jellyfin unreachable, a TV failing its token check, yt-dlp update available after failures.
- The database is backed up by the existing appdata backup, using SQLite's online backup so the copy is consistent.
- Secrets (media server tokens, AI keys, the notifier token) are stored on the server only and never sent to the TV
  app or written into docs.

## Consequences

- Same shape as the household's other services, so the same habits apply.
- Everything depends on the home server. When it is down, the kids' app is down.
- Large downloads and conversions compete with Plex and the other services for disk and CPU. Queues are sequential and low
  priority by default for that reason.

## Alternatives

Run on the HA box: about 4 GB of memory in total, no room. Several containers (API, worker, transcoder): more to run
for no benefit at this size.

## Where it lives

`Dockerfile`, `docker-compose.yml`, `scripts/deploy.sh`, `server/app/notify.py`, `docs/runbooks/deploy.md`.

## Revision 2026-12-05: the first alert, "downloads have stalled", through Home Assistant

Nothing downloaded from 2026-11-26 to 2026-12-05 ([ADR 0004](0004-download-with-ytdlp-queue-and-schedule.md),
revision 2026-12-05). Nobody noticed for nine days. The only sign was the small activity pill on the parents' page,
and none of the alerts above was built.

- **Stalled** means: videos are waiting, a parent has not paused downloads, the library is not full, and no
  download has finished for 24 hours (`STALLED_AFTER_S`).
- The day counts from the latest of three moments: the last download that finished, when the oldest waiting video
  went into the queue, and when a pause or a full library ended. So the first video after a quiet week is not a
  stall, and neither is a queue a parent has just resumed.
- It is worked out from the database each time it is asked for. No background job has to keep running for it to be
  right, and a restart does not start the day over.
- The parents' page says it in a red banner on Kids (the first page a parent sees), Library and Downloads: since
  when, how many videos wait, and why when that is known (YouTube's "not a bot", with the number of breaks in a
  row), with "Resume now" to end the break. The pill says "Downloads have stalled".
- It goes out through **Home Assistant, not Telegram**. The status of
  [ADR 0020](0020-home-assistant-through-a-plain-api.md) now has `downloads_stalled`, `downloads_stalled_hours`,
  `downloads_waiting` and `downloads_stalled_message` (a few plain sentences, ready to send). The example package
  has the sensors and an automation that sends the message to a phone.
- **Once per stall.** The sensor goes on once and stays on until a download finishes, and the automation fires on
  that change only. The server keeps no record of what was sent.
- Why not the Telegram notifier: it needs a bot token kept on the server, a settings screen, a sender and a record
  of what was sent. Home Assistant already asks for the status every 30 seconds and already reaches the parents'
  phones. The one notifier stays the plan for a house without Home Assistant; such a house has only the banner.

What it does not cover:

- Downloads that fail for another reason leave the queue as "failed", so they are not waiting. Home Assistant sees
  them as `downloads_failed`. "Repeated download failures" and the other alerts in the list above are still not
  built.
- A stall shorter than a day is not told.
- After the server was off for more than a day, the status says stalled for the minute until the first download
  finishes. The automation waits ten minutes before it sends, so that stays quiet.

One new column, `jobs.queued_at`: when a failed download was put back in the queue. Without it a video that failed
a month ago and was retried today would look like a month of waiting.

Where it lives: `server/app/downloads/stall.py`, `server/app/api/automation.py` (status), `server/app/api/extras.py`
(activity), `server/app/static/admin/app.js` (`drawStall`), `server/migrations/0010_job_queued_at.sql`,
`docs/home-assistant/kidtube.yaml`, [deploy runbook](../runbooks/deploy.md), `server/tests/test_stall.py`.
