# Deploy and run

The server is one container, `kidtube`. These steps use an Unraid host as the example; any Docker host works.

| What | Example |
|---|---|
| Parents' page | `http://<host>:8460/admin/` |
| Unraid template | `/boot/config/plugins/dockerMan/templates-user/my-kidtube.xml` (start from `unraid/my-kidtube.xml`) |
| App data (database, cookies file (added on Settings › YouTube sign-in), your own characters) | `/mnt/user/appdata/kidtube` → `/data` |
| Videos | `/mnt/user/Media/Kids` → `/library` |
| Runs as | `--user 99:100` (nobody:users on Unraid) |
| Network | `host`, so the server can download over more than one route (see below) |
| Image | `kidtube:latest`, built on the host from the repo |

Without Unraid:

```bash
docker build -t kidtube .
docker run -d --name kidtube --network host -v /path/to/data:/data -v /path/to/videos:/library   -e KIDTUBE_ADMIN_PASSWORD=change-me kidtube
```

## Host networking, and more than one route to YouTube

YouTube refuses an address, not a machine. When it answers "Sign in to confirm you're not a bot" from one address,
the same video often comes down from another. So the server downloads over several routes in turn and rests one
that is refused for 6 hours (ADR 0004). A route is a local address to send from:

| Route | Sends from | Leaves by |
|---|---|---|
| `ipv4` | any IPv4 address | the host's own line |
| `ipv6` | any IPv6 address | wherever the host's IPv6 goes. Check this: on our host it is a VPN tunnel, not the house |
| named in `KIDTUBE_ROUTES` | that address | wherever the host routes traffic from it |
| `pool` | (a proxy, not an address) | a shared pool of VPN exits, set on Settings › Download pool. Takes its turn last; one job per download, so a download keeps one exit |

For this the container runs on the host's network (`Network: host` in the template; the port mapping is then
ignored and the server listens on 8460 directly). On the bridge network it has one route, and works as before.

**VPN tunnels on Unraid.** A tunnel of the kind "VPN tunneled access for docker" (Settings › VPN Manager) gets a
Docker network named after it: `wg4` is `172.31.204.0/24`, `wg3` is `172.31.203.0/24`. The host owns the first
address of each, and what it sends from there leaves through the tunnel. So:

```
KIDTUBE_ROUTES=miami=172.31.204.1,sweden=172.31.203.1
```

The names are yours; they show in the log and in the `yt_address` setting. A tunnel that is switched off is skipped
and joins again by itself when it is switched on. Do not put the container on the tunnel's network instead: the TVs
would lose the server whenever the tunnel is down.

To check a route by hand (it prints the address the world sees):

```bash
ssh <host> 'curl -s --interface 172.31.204.1 https://api.ipify.org'
```

Which route is in use: the `yt_address` setting. The log says "going on over miami" when a refused one is left.
Which routes are resting: the `yt_refused` setting, each with the time YouTube refused it. Both are kept over a
restart, so a deploy does not send downloads back to a route YouTube has just refused.

## Update after a change

```bash
bash scripts/deploy.sh
```

It needs `KIDTUBE_HOST=user@host` (in the environment, or in `deploy.local.env` in the repo root, which git ignores).
It refuses to run with uncommitted changes, builds the image on the host from `git archive HEAD`, tags it
`kidtube:latest` and `kidtube:<commit>`, and recreates the container from the template with Unraid's
`update_container`.

## The PO token helper

YouTube flags a server that downloads a lot ("Sign in to confirm you're not a bot"). A PO token helper avoids most of
that. Run it next to colors and point `KIDTUBE_POT_URL` at it:

```bash
docker run -d --name bgutil-pot-provider --init --restart unless-stopped -p 4416:4416   brainicism/bgutil-ytdlp-pot-provider:2.0.2
```

Keep its tag equal to the `bgutil-ytdlp-pot-provider` version in `server/requirements.txt` (the yt-dlp plugin that
talks to it). Check it with `curl http://<host>:4416/ping`. When YouTube blocks anyway, downloads take a break by
themselves (ADR 0004) and the activity pill says until when.

## A message when downloads stall

When videos wait and nothing has downloaded for a day, the parents' page says so in a red banner on Kids, Library
and Downloads: since when, how many videos wait and why. Paused downloads and a full library do not count
(ADR 0023, revision 2026-12-05).

Nobody opens the page every day, so Home Assistant sends it to a phone:

1. On the parents' page, Settings › Home Assistant: make a key.
2. Put `docs/home-assistant/kidtube.yaml` in Home Assistant's `config/packages/`. If a copy is already there, add
   the three "downloads" sensors and the automation "kidtube says when downloads have stalled" to it. Set the
   server's address, and the key in `secrets.yaml`.
3. In that automation, change `notify.notify` to the phone to tell (for example `notify.mobile_app_<your phone>`).
4. Restart Home Assistant.

The message is sent once per stall, ten minutes after it begins, and not again until downloads have worked and
stalled again. To see what Home Assistant sees:

```bash
curl -s -H "Authorization: Bearer <key>" http://<host>:8460/api/automation/v1/status | grep -o '"downloads_[a-z_]*":[^,]*'
```

Without Home Assistant there is only the banner.

## Your own characters

Profile characters beyond the built-in set go in `/data/characters/<id>.svg` (ADR 0036). They show up in the picker
next to the built-in ones. Keep artwork you don't own out of the repository; this folder is the place for it.

## Roll back

```bash
ssh <host> 'docker images kidtube'                 # find the previous commit tag
ssh <host> 'docker tag kidtube:<commit> kidtube:latest && /usr/local/emhttp/plugins/dynamix.docker.manager/scripts/update_container kidtube'
```

Database migrations take a backup first: `<data>/kidtube.pre-migrate-*.db` (last five kept).
To restore one: stop the container, copy it over `kidtube.db` (and delete `kidtube.db-wal`, `kidtube.db-shm`), start.

## First run

`KIDTUBE_ADMIN_PASSWORD` in the template sets the parents' password once, if none is set yet. After that it is
ignored; change the password in the page (More, Change password), which also signs out other sessions.

## Locked out of the parents' page

Forgot the password? Set a new one from the server (it asks twice, echoes nothing, and signs out every browser):

```bash
ssh -t <host> 'docker exec -it kidtube python -m app.reset_password'
```

Changing `KIDTUBE_ADMIN_PASSWORD` does nothing once a password exists; this command is the way back in.

## Keys

- **Home Assistant key** (More › Home Assistant): shown as its last four characters; Show and Copy fetch it on purpose.
  Make a new key to rotate it, or Turn off to stop Home Assistant reaching the app.
- **Plex token** (More › Plex): Change the connection to replace it, Disconnect Plex to forget it. Disconnect also
  overrides a `KIDTUBE_PLEX_TOKEN` in the template.

## yt-dlp needs a JavaScript runtime

YouTube now needs a JavaScript runtime to solve its player challenges. The image ships deno. yt-dlp rejects old
deno versions as "unsupported" and then every video comes back "This video is not available": check with

```bash
ssh <host> 'docker exec kidtube python -m yt_dlp -v --simulate "https://www.youtube.com/watch?v=<id>" 2>&1 | grep -i "JS runtimes"'
```

When downloads start failing the same way, bump deno (Dockerfile) or yt-dlp (`server/requirements.txt`) and deploy.

## Not done yet

- A health check: `http://<host>:8460/healthz` answers 200 when the server is up (good for Uptime Kuma).
- Alerts to Telegram (ADR 0023) are not built. "Downloads have stalled" goes out through Home Assistant (above); the
  other alerts of ADR 0023 are not built.
