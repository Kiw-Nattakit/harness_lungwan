# Harness_LungWan

Web console for driving `pi` sessions inside Docker containers.

It does **not** create containers, does **not** build images, and does **not** run
any AI outside your containers.

There is exactly one surface: **chat**. Messages, streaming text, tool cards, a
model picker fed by your own AI provider config, `@`-mentions of workspace files,
file attachments, extension dialogs, and a **knowledge base** — all backed by
`pi --mode rpc` running inside the target container. No terminal is rendered and
no tmux is involved.

Knowledge documents are written or **uploaded** (text, Markdown, code) in the
console (**◫**) and republished into each container as pi's own resources: long,
situational docs become **skills** the model loads on demand, short rules go into
**`APPEND_SYSTEM.md`** so every answer follows them. A document can also be
marked **read-first** — an extension then blocks `write`/`edit`/`bash` until the
agent has actually read it. See [docs/KNOWLEDGE.md](docs/KNOWLEDGE.md).

**Policy** (**⚖**) is the lighter sibling: a few short rules injected into the
running agent's prompt on every turn, so editing one applies to the next message
without restarting the chat. See [docs/POLICY.md](docs/POLICY.md).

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

On a server, add the VPS override so logs rotate and every service has a resource
ceiling:

```bash
docker compose -f compose.yaml -f compose.vps.yaml up -d --build
```

And if you want the agent to have its own Docker daemon (full power inside a
box), start the sandbox and point `TARGET_CONTAINERS` at it:

```bash
docker compose -f compose.sandbox.yaml up -d   # container "ai-dind"
# .env: TARGET_CONTAINERS=ai-dind
```

## What it is

| Concern | Where it lives |
|---|---|
| The AI | Inside your existing container (`pi`) — untouched |
| Chat protocol | `pi --mode rpc` in the container (`docker exec`, TTY off) |
| File browsing / uploads | Inside your existing container (`/tmp/harness-uploads`) |
| Git history panel | Read-only `git log`/`status`/`show` in the same container |
| Git guard | Every mutating git command needs your approval in the UI ([docs/GIT-GUARD.md](docs/GIT-GUARD.md)) |
| Knowledge base | Harness store → pi skills + `APPEND_SYSTEM.md` in each container ([docs/KNOWLEDGE.md](docs/KNOWLEDGE.md)) |
| Policy | Short rules injected into the **running** agent's prompt every turn — edits apply on the next message ([docs/POLICY.md](docs/POLICY.md)) |
| Workspaces | Create/remove project containers from the console (`harness-ws-*` only) ([docs/WORKSPACES.md](docs/WORKSPACES.md)) |
| Auth (optional) | One token + session cookie for REST and the chat socket when the console is public ([docs/AUTH.md](docs/AUTH.md)) |
| Preview | Open a dev server from any container in the browser, no published port ([docs/PREVIEW.md](docs/PREVIEW.md)) |
| AI jail (optional) | `ai-dind` sandbox with its own Docker daemon ([docs/SANDBOX.md](docs/SANDBOX.md)) |
| Usage / cost report | Token + spend counters read from every proxied response, plus real credit balances where the provider exposes one ([docs/USAGE.md](docs/USAGE.md)) |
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
| `KNOWLEDGE_FILE` | `/data/knowledge.json` | Knowledge documents (0600, on the same volume) |
| `KNOWLEDGE_GUARD` | `1` | Install the read-before-acting extension (`0` = never enforce it) |
| `POLICY_FILE` | `/data/policy.json` | Live policy rules (0600, same volume) |
| `HARNESS_TOKEN` | *(empty)* | Enables authentication; leave empty behind a tunnel |
| `HARNESS_SESSION_TTL_MS` | `604800000` | Login lifetime (7 days, stateless cookie) |
| `WORKSPACES_FILE` | `/data/workspaces.json` | Registry of containers the console created |
| `WORKSPACE_IMAGE` | `ai-sandbox:latest` | Image used by the default workspace template |
| `WORKSPACE_TEMPLATES` | *(empty)* | Extra templates as JSON (id/label/image/cpus/memoryMb) |
| `PREVIEW` | `1` | `0` disables the preview proxy |
| `PREVIEW_DOMAIN` | `localhost` | Suffix for Host-mode preview URLs |
| `USAGE_FILE` | `/data/usage.jsonl` | Per-call token log (metadata only, 0600) |
| `USAGE_RETENTION_DAYS` | `180` | Age limit for the usage log |
| `USAGE_TZ` | `Asia/Bangkok` | Day boundary for the report |
| `AI_STREAM_USAGE` | `1` | Add `stream_options.include_usage` so streaming reports tokens |
| `PRICING_FILE` | `/data/pricing.json` | Cached price catalogue |
| `PRICING_SOURCE` | OpenRouter `/api/v1/models` | Where prices come from |
| `BALANCE_TTL_MS` | `900000` | Cache for provider balance checks (OpenRouter/DeepSeek) |
| `BUDGET_FILE` | `/data/usage-budget.json` | Daily/monthly USD ceilings edited in the report |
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

- [HANDBOOK.md](HANDBOOK.md) — everything in one file (Thai), for pasting/sharing
- [SPEC.md](SPEC.md) — architecture, data flow, threat model
- [docs/CHAT.md](docs/CHAT.md) — native chat: process model, protocol, trade-offs
- [docs/KNOWLEDGE.md](docs/KNOWLEDGE.md) — knowledge base: skills vs. system prompt, sync lifecycle
- [docs/USAGE.md](docs/USAGE.md) — token accounting: where the counters come from, cost model, retention
- [docs/POLICY.md](docs/POLICY.md) — live policy: how an edit reaches a running agent, when a restart happens
- [docs/UPGRADE.md](docs/UPGRADE.md) — updating the running containers: rebuild, settings, checklist, rollback
- [docs/VPS.md](docs/VPS.md) — deploying on a VPS: SSH tunnel, firewall, backups, spend limits
- [docs/SANDBOX.md](docs/SANDBOX.md) — the AI's own Docker (DinD): threat model, limits, verification
- [docs/WORKSPACES.md](docs/WORKSPACES.md) — creating project containers from the web: templates, proxy boundary
- [docs/PREVIEW.md](docs/PREVIEW.md) — host/path preview modes, requirements, limits, security
- [docs/AUTH.md](docs/AUTH.md) — protecting a public console: token, cookie sessions, reverse proxy
- [docs/AI-PROXY.md](docs/AI-PROXY.md) — multi-provider config, model picking, credential boundary
- [docs/SECURITY.md](docs/SECURITY.md) — root boundary and what the proxy does/does not protect
- [docs/API.md](docs/API.md) — REST + WebSocket contract
- [docs/OPEN-QUESTIONS.md](docs/OPEN-QUESTIONS.md) — decisions deferred to Phase 2

## Status

Phase 1 + auto-provision + native chat + AI proxy. See [docs/PHASE-1.md](docs/PHASE-1.md) §6
for what was executed and what still needs a live Docker daemon.
