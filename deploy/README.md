# Vigilia - production deploy (ARM64 VPS + Dokploy)

`docker-compose.prod.yml` is deployed by Dokploy (compose from Git). Variables
are listed in `.env.example`; Dokploy writes the real `.env` next to the compose
file. Secrets never live in the repo.

## Architecture

```
Internet --443--> Traefik (Dokploy) --/ --------------> frontend:80   (nginx, static SPA)
                                     --/api, /socket.io-> backend:3000 (NestJS)

backend --> postgres:5432          (private)
backend --> mediamtx:9997 / :8889  (Control API + WHEP, private, shared-secret auth)
mediamtx --> backend:3000/api/v1/internal/mediamtx/auth   (auth hook, source IP 172.30.0.10)
backend --> lpr:8000               (manager, WORKER_MANAGER_SECRET)
lpr --> backend:3000/api/v1        (service API key)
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
   `mediamtx` start independently.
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
