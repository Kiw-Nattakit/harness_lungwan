# AUTH — protecting a publicly reachable console

The console has no accounts and no roles. It has **one token**, and only if you
set it.

| How you reach it | Set `HARNESS_TOKEN`? |
|---|---|
| SSH tunnel (`ssh -L 2001:127.0.0.1:2001`) | **no** — the tunnel already authenticates you |
| Tailscale / WireGuard (`tailscale serve`) | usually no — the tailnet is the boundary |
| Public URL behind a TLS reverse proxy | **yes**, and keep the proxy in front |

```bash
# generate one
openssl rand -base64 32
# .env
HARNESS_TOKEN=ts9…your…random…value
docker compose -f compose.yaml -f compose.vps.yaml up -d
```

The console then shows a login screen; the token is exchanged once for an
HttpOnly session cookie. Nothing is stored in `localStorage`.

## What is protected

| Surface | Without a session |
|---|---|
| `GET /api/targets`, `/api/workspaces`, `/api/files/*`, `/api/git/*`, `/api/providers`, `/api/knowledge`, `/api/policy`, `/api/usage*` | **401** |
| `WS /api/chat/:target` | handshake refused (401), client shows `4401` |
| `/preview/*` (path mode) | **401** |
| `GET /api/health` | public — it only reports reachability (monitoring) |
| `GET /api/auth/*` | public — that is how you log in |
| `GET /api/ai/:provider/*` | public, but **requires the per-container placeholder token** (docs/AI-PROXY.md). `pi` inside a container has no browser cookie, so this endpoint keeps its own credential. |
| The SPA shell (`/`, `/assets/*`) | public — the login form lives in it and it holds no data |

## Sessions

- Cookie `harness_session` = `v1.<issuedAt>.<HMAC>` signed with a key derived from
  `HARNESS_TOKEN`; `HttpOnly`, `SameSite=Lax`, `Path=/`, `Max-Age` =
  `HARNESS_SESSION_TTL_MS` (default 7 days), `Secure` when the request arrived
  over https (`X-Forwarded-Proto`).
- **Stateless**: restarting the harness does not log you out, and rotating
  `HARNESS_TOKEN` logs everyone out (old signatures stop verifying).
- Logout (`⏻` in the sidebar) clears the cookie.

Scripts can skip the cookie entirely:

```bash
curl -s -H "authorization: Bearer $HARNESS_TOKEN" localhost:2001/api/targets
```

## Behind a TLS reverse proxy

The console must stay bound to loopback; the proxy is the only public listener.
Caddy example (WebSocket upgrade is automatic):

```caddy
console.example.com {
  reverse_proxy 127.0.0.1:2001
}
```

Nginx needs the upgrade headers:

```nginx
location / {
  proxy_pass http://127.0.0.1:2001;
  proxy_http_version 1.1;
  proxy_set_header Upgrade $http_upgrade;
  proxy_set_header Connection "upgrade";
  proxy_set_header X-Forwarded-Proto $scheme;
  proxy_read_timeout 3600s;   # a chat can idle for a while
}
```

## Preview + auth

- **Path mode** (`/preview/<container>/<port>/`) works: it is the same origin, so
  the session cookie is sent.
- **Host mode** (`<container>-<port>.localhost`) is **refused** while auth is on:
  cookies are host-scoped, so the subdomain would never carry the session. The
  console answers `403 PREVIEW_HOST_AUTH` with that explanation.

## Threat model / limits

| Covered | Not covered |
|---|---|
| Someone finding the URL cannot use the console | No per-user accounts: everyone shares one token |
| Session cookie is HttpOnly and HMAC-signed | No rate limiting besides a 250 ms delay on a bad login — put fail2ban / proxy rate limits in front |
| Token never reaches the browser after login | A leaked token = full console; rotate it (`HARNESS_TOKEN`) and restart |
| `Secure` cookie auto-detected behind TLS | A plain-http public deployment leaks the token; use TLS |

## Troubleshooting

| Symptom | Cause / fix |
|---|---|
| Login screen keeps coming back | cookie blocked (third-party/incognito), or the proxy strips `set-cookie` |
| 401 on every API call right after login | console served over https but the proxy does not send `X-Forwarded-Proto: https`, so the cookie was set without `Secure` and rejected — add the header |
| Login accepts the token but the chat disconnects with `4401` | you are using a Bearer header (script) in the browser; the socket needs the cookie, so log in through the form |
| Host-mode preview returns 403 | expected with auth on — use path mode |
| Everything is open even though a token is set | `HARNESS_TOKEN` empty in the container: check `docker compose config` / `.env` quoting |
