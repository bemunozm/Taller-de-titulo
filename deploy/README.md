# Vigilia - production deploy (ARM64 VPS + Dokploy)

`docker-compose.prod.yml` is deployed by Dokploy (compose from Git). Variables
are listed in `.env.example`; Dokploy writes the real `.env` next to the compose
file. Secrets never live in the repo.

> **MediaMTX 1.22.1** (was 1.15.2): 1.15.2 left RTP padding bytes of large Hikvision keyframes inside the video (artifacts at the bottom of the image). `deploy/mediamtx.yml` has `moq: no`, `*AllowOrigins` lists and no global `rtspUDPReadBufferSize` (that key makes the Control API deadlock on `paths/replace`). Dokploy does not recreate the container when only `mediamtx.yml` changes; here the image changes, but verify after deploying that `/v3/info` reports `v1.22.1` and that registering a camera answers.

## Architecture

```
Internet --443--> Traefik (Dokploy) --/ --------------> frontend:80   (nginx, static SPA)
                                     --/api, /socket.io-> backend:3000 (NestJS)

backend --> postgres:5432          (private)
backend --> mediamtx:9997 / :8889  (Control API + WHEP, private, shared-secret auth)
mediamtx --> backend:3000/api/v1/internal/mediamtx/auth   (auth hook, source IP 172.30.0.10)
backend --> lpr:8000               (manager, WORKER_MANAGER_SECRET)
lpr --> backend:3000/api/v1        (service API key)
lpr --> mediamtx:8554              (RTSP read, user vigilia-vision; only with WORKERS_READ_FROM_MEDIAMTX=true)
browsers <--UDP 8189--> mediamtx   (WebRTC media, published on the host)
ESP32 modules --Tailscale--> host:3000 (backend)
```

Traefik labels and the `dokploy-network` are added by Dokploy to the services
that get a domain (`frontend`, `backend`). Every service also stays on the
private `vigilia` bridge (172.30.0.0/24), so service names keep resolving.

## Ports

| Port | Published | Why |
|------|-----------|-----|
| 3000/tcp (backend) | yes | ESP32 gate modules reach the backend over Tailscale. The Hetzner firewall must block it from the internet; public traffic uses Traefik. |
| 8189/udp (mediamtx) | yes | WebRTC ICE media to browsers. Open it in the Hetzner firewall. |
| 8889, 9997 (mediamtx) | no | WHEP signaling and Control API: only the backend uses them. |
| 8554/tcp (mediamtx) | no | RTSP for the vision workers (`lpr`) only, over the private network. Never publish it. |
| 5432, 8000, 80 | no | postgres, LPR manager and nginx are reached only through the private network / Traefik. |

`MEDIAMTX_AUTH_ALLOWED_IPS=172.30.0.10` is the fixed IP of `mediamtx`; the
backend only accepts the auth hook from that socket address.

## First deploy / bootstrap

1. Copy `.env.example` into Dokploy's Environment tab and fill in the secrets
   (`openssl rand -base64 32`). `HUB_FIRMWARE_PUBLIC_KEYS` is mandatory
   because the backend refuses to boot in production with a firmware directory
   and no signature keys. For `LPR_SERVICE_API_KEY` put a temporary non-empty
   value (step 4 replaces it).
2. Deploy. Startup order: `postgres` (healthy) -> `backend` (its entrypoint runs
   `typeorm migration:run`; if a migration fails the container exits and the
   server never starts) -> `lpr` (waits for a healthy backend). `frontend` and
   `mediamtx` start independently. `backend` is healthy when
   `GET /api/v1/health` answers 200 (server up and the database replies; 503
   otherwise). On `docker stop`/redeploy it shuts down gracefully: it stops
   accepting connections, lets in-flight requests finish (up to 15 s, hard stop
   at 25 s) and exits within its 30 s `stop_grace_period`. `frontend` does not
   wait for `backend` on purpose: it only serves static files, so it can start
   (and keep serving the app shell) while the backend is migrating or restarting.
3. Create the first admin (registration is disabled). Idempotent:
   ```
   docker compose -p <project> exec backend \
     node scripts/seed-admin.js <email> '<password>' '<name>' <rut> <phone>
   ```
   (In Dokploy, use the container terminal of `backend`.)
4. Sign in as that admin and issue the service API key for the LPR
   (`POST /api/v1/auth/service-api-keys`, permission `auth.manage-service-tokens`).
   Put it in `LPR_SERVICE_API_KEY` and redeploy `lpr` only.
5. Register cameras from the UI: the backend creates the MediaMTX paths through
   the Control API and notifies the LPR manager.

## Camera preview in sub-stream

The app's camera mosaic shows the normal-quality sub-stream instead of the HD
stream, and asks for HD only when one camera is opened alone. The browser sends
`quality: "main" | "sub"` in `POST /streams/whep`; with `"sub"` the backend
negotiates with the companion path `<mount>__sub` in MediaMTX (the same path the
LPR uses, derived from a source URL ending in `-hd`). A camera without a derivable
sub-stream, or whose sub-stream has no video, is served in HD with no error; the
response reports the quality actually served (`quality`). `GET /cameras` returns
`hasSubStream` per camera.

| Variable | Meaning |
|----------|---------|
| `CAMERAS_PREVIEW_SUB_STREAM` | `true` / `false` (default `true`). Wired in the compose. Needs `CAMERAS_REGISTER_IN_MEDIAMTX=true` (already set there); without it the feature does nothing. |

The backend registers `<mount>__sub` for every active camera with a derivable
sub-stream when this switch is on **or** when the LPR needs it
(`WORKERS_READ_FROM_MEDIAMTX=true` and LPR enabled on the camera): turning the preview
off never removes the LPR's sub-stream. To turn it off set
`CAMERAS_PREVIEW_SUB_STREAM=false` and redeploy `backend`: `hasSubStream` becomes
`false`, every viewer is served HD again and the MediaMTX hook denies `__sub` to the
backend; on the next resync the paths that only the preview needed are deleted.

## Vision workers reading from MediaMTX

By default each `lpr` worker pulls every camera straight from the relay, so an HD
camera is uploaded two or three times (Guardian, plate HD, plate substream).
With `WORKERS_READ_FROM_MEDIAMTX=true` the workers read from this stack's MediaMTX,
which already pulls each path from the relay once and shares it among readers.

Variables (backend; the compose already wires them):

| Variable | Meaning |
|----------|---------|
| `WORKERS_READ_FROM_MEDIAMTX` | `true` / `false` (default `false`). Also passed to `lpr`, informational: changing it recreates that container. |
| `MEDIAMTX_VISION_SECRET` | Password of the read-only RTSP user `vigilia-vision`. >= 32 chars, only `[A-Za-z0-9_-]` (it travels inside an RTSP URL; any other character makes the backend refuse to start), different from `MEDIAMTX_AUTH_SECRET`. Required when the switch is `true` (the backend refuses to start without it). |
| `MEDIAMTX_VISION_ALLOWED_IPS` | IPs from which MediaMTX may report a vision read. Set in the compose to `172.30.0.20`, the **fixed IP of the `lpr` container**: if you change one, change the other. Required when the switch is `true`; in production it cannot contain loopback or `MEDIAMTX_AUTH_ALLOWED_IPS` (MediaMTX's own IP). |
| `MEDIAMTX_RTSP_URL` | Where workers reach MediaMTX: `rtsp://mediamtx:8554` (fixed in the compose; `rtsp://host[:port]`, no credentials or path). |

How it works: the backend gives the workers `rtsp://vigilia-vision:<password>@mediamtx:8554/<mount>`
(never the camera/relay URL) and, for LPR cameras whose source ends in `-hd`, a
companion path `<mount>__sub` (the substream) that it registers in MediaMTX. The
password is **per camera and path**: `HMAC-SHA256(MEDIAMTX_VISION_SECRET, "<cameraId>:<path>")` in hex (the camera id is a UUID that is never recycled, unlike mounts). The master
secret never leaves the backend, so a leaked URL (or the one a condominium admin can
read through a service API key) opens only its own path. The MediaMTX auth hook allows that
user only to **read** over **rtsp**, only from the `lpr` container IP, only the path whose
HMAC it presents, and only for active cameras (and the `__sub` of those with LPR);
everything else is denied. Camera source URLs that point at MediaMTX itself (user
`vigilia-vision`, or the `MEDIAMTX_RTSP_URL` host:port while the switch is on) are rejected
when saving.

Turn on:

1. Generate the secret (`openssl rand -hex 32`) and set `MEDIAMTX_VISION_SECRET`
   in Dokploy's environment. `CAMERAS_REGISTER_IN_MEDIAMTX` must be `true` (the compose
   default); with the switch on, the backend refuses to start otherwise.
2. Make sure the running MediaMTX has the new `mediamtx.yml` (`rtsp: yes`,
   `rtspTransports: [tcp]`): redeploy so the `mediamtx` container restarts.
3. Set `WORKERS_READ_FROM_MEDIAMTX=true` and redeploy. `backend` and `lpr` are
   recreated; on startup the backend registers the `__sub` paths and `lpr`
   reconciles every camera with the new URLs.
4. Check: the backend log has no startup error; `docker compose logs mediamtx`
   shows RTSP readers (`vigilia-vision`) on the camera paths and ONE session per
   source path; relay egress (Tailscale) drops to one stream per camera.

Roll back: set `WORKERS_READ_FROM_MEDIAMTX=false` (the secret can stay) and
redeploy. The workers get the camera URLs again and the hook denies the vision
user at once. Restart `mediamtx` as well to clear the leftover `__sub` paths
(they live in memory only and are harmless: nobody can read them).

Operational notes: while the switch is on, MediaMTX is a single point of failure for
vision (if it restarts, the workers reconnect by themselves and the backend
re-registers the paths within ~30 s). Each RTSP connection makes two calls to the
auth hook; they share the `mediamtx-auth` rate limit (3000/min) with WHEP.

## Operations notes

- Postgres data, OTA firmware (`/data/firmware`), LPR detections/logs and the
  Hugging Face model cache live in named volumes; do not prune them.
- `frontend` bakes `VITE_*` at build time: changing `PUBLIC_URL` or the privacy
  texts requires a rebuild of `frontend`.
- MediaMTX is pinned (`MEDIAMTX_VERSION`); the config in `mediamtx.yml` was
  validated on that version. Review warnings in its log before bumping.
- `TRUST_PROXY=1` assumes exactly one proxy (Traefik) in front. Clients that hit
  `:3000` directly (ESP32) bypass it, so `X-Forwarded-For` from those requests is
  client-controlled: keep that port reachable only through Tailscale.
