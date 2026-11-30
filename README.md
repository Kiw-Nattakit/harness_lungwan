# Harness_LungWan

Web console for driving `pi` sessions inside Docker containers.

It does **not** create containers, does **not** build images, and does **not** run
any AI outside your containers.

There is exactly one surface: **chat**. Messages, streaming text, tool cards, a
model picker fed by your own AI provider config, `@`-mentions of workspace files,
file attachments, and extension dialogs — all backed by `pi --mode rpc` running
inside the target container. No terminal is rendered and no tmux is involved.

With `AUTO_PROVISION=1` (default) it *starts stopped target containers*. Container
creation/removal stays impossible (see docs/SECURITY.md).

## Quick start

```bash
cp .env.example .env
# edit .env → TARGET_CONTAINERS=container1,container2,container3
docker compose up -d --build
open http://localhost:2001
```

On boot the harness auto-starts each target container and lists it as a card.
Clicking a card opens the chat.

## What it is

| Concern | Where it lives |
|---|---|
| The AI | Inside your existing container (`pi`) — untouched |
| Chat protocol | `pi --mode rpc` in the container (`docker exec`, TTY off) |
| File browsing / uploads | Inside your existing container (`/tmp/harness-uploads`) |
| Git history panel | Read-only `git log`/`status`/`show` in the same container |
| Git guard | Every mutating git command needs your approval in the UI ([docs/GIT-GUARD.md](docs/GIT-GUARD.md)) |
| Web UI + relay | New `harness-web` container (no AI, no model keys) |
| Docker API access | Narrowly scoped `docker-socket-proxy` (no root on host) |

## Configuration (`.env`)

| Var | Default | Purpose |
|---|---|---|
| `TARGET_CONTAINERS` | `ai-sandbox` | Comma-separated allowlist (only source of container identity) |
| `AUTO_PROVISION` | `1` | Start stopped containers on boot (`0` = never touch them) |
| `CHAT_PI_ARGS` | `--mode rpc --session-id webchat` | argv for the chat process (server config, never request input) |
| `PI_BIN` | `pi` | Executable for chat mode |
| `CHAT_IDLE_MS` | `900000` | Reap an unwatched chat process after this long |
| `LOG_LEVEL` | `info` | `debug` \| `info` \| `warn` \| `error` |
| `PROVIDERS_FILE` | `/data/providers.json` | AI provider config incl. keys (0600, on a volume) |
| `AI_PROXY_BASE_URL` | `http://harness-web:2001` | URL a container uses to reach the AI proxy |

## AI providers (no keys in containers)

Add any number of vendors in the UI — **⚙ → AI Providers** — then pick a model per
chat from the header dropdown. Keys are stored **only** in the harness
(`/data/providers.json`, `0600`, docker volume, gitignored). Containers receive a
placeholder token and call the harness's `/api/ai/<provider>` proxy, so the agent
inside the sandbox can never read a real key from env, files, `/proc`, or a session
log. See [docs/AI-PROXY.md](docs/AI-PROXY.md) for the threat model and the one
networking step it needs.

## Documentation

- [SPEC.md](SPEC.md) — architecture, data flow, threat model
- [docs/CHAT.md](docs/CHAT.md) — native chat: process model, protocol, trade-offs
- [docs/AI-PROXY.md](docs/AI-PROXY.md) — multi-provider config, model picking, credential boundary
- [docs/SECURITY.md](docs/SECURITY.md) — root boundary and what the proxy does/does not protect
- [docs/API.md](docs/API.md) — REST + WebSocket contract
- [docs/OPEN-QUESTIONS.md](docs/OPEN-QUESTIONS.md) — decisions deferred to Phase 2

## Status

Phase 1 + auto-provision + native chat + AI proxy. See [docs/PHASE-1.md](docs/PHASE-1.md) §6
for what was executed and what still needs a live Docker daemon.
