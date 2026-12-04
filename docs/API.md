# API — Harness_LungWan

Base: `http://localhost:2001`
All REST responses are JSON. All errors share the shape:

```json
{ "error": { "code": "TARGET_NOT_ALLOWED", "message": "target 'foo' is not in TARGET_CONTAINERS" } }
```

No endpoint accepts a Docker `HostConfig`, `Binds`, `Privileged`, `CapAdd`, or a
client-supplied command string. See [SECURITY.md](SECURITY.md) G1–G4.

---

## Auth — `GET /api/auth/me` · `POST /api/auth/login` · `POST /api/auth/logout`

Only relevant when `HARNESS_TOKEN` is set (docs/AUTH.md). `me` reports the state,
`login` takes `{ "token": "…" }` and answers with the `harness_session` cookie,
`logout` clears it. Every other endpoint (except `/api/health` and the AI proxy)
requires either that cookie or `Authorization: Bearer <token>`; otherwise **401
`UNAUTHORIZED`**.

---

## GET /api/health

Reports whether the harness can reach the Docker API through the proxy.

**200**

```json
{ "ok": true, "docker": { "reachable": true, "version": "27.x" } }
```

**503** when the proxy/daemon is unreachable — `ok:false`, `docker.reachable:false`.

---

## GET /api/targets

Lists allowlisted containers and their tmux sessions. Sessions are **discovered** at
request time; `TMUX_SESSIONS` is only a fallback label when discovery is unavailable.

**200**

```json
{
  "targets": [
    {
      "name": "ai-sandbox",
      "running": true,
      "image": "ai-sandbox:latest",
      "workspace": "/home/sandboxuser/workspace",
      "sessions": ["pi"],
      "sessionsError": null
    },
    {
      "name": "other-sandbox",
      "running": false,
      "image": "ai-sandbox:latest",
      "workspace": null,
      "sessions": [],
      "sessionsError": "container not running"
    }
  ]
}
```

Notes:

- `sessions` comes from `exec: tmux list-sessions -F '#{session_name}'`. A non-zero exit
  (no tmux server) yields `sessions: []` plus `sessionsError`.
- `workspace` is read from the container's `WORKDIR`/first bind mount for display only.
  It is never used to resolve paths server-side.
- Containers in `TARGET_CONTAINERS` that do not exist are returned with
  `running:false` and an `inspectError`, so a typo is visible rather than silently dropped.

---

## WS /api/chat/:target

Native web chat with `pi --mode rpc` running **inside** the target container.
This is the primary surface; the browser never renders a terminal for it.
See [CHAT.md](CHAT.md) for the process model and trade-offs.

All frames are **TEXT** frames, one JSON object each.

### Handshake

- `:target` MUST appear in `TARGET_CONTAINERS`, otherwise the socket closes with
  code **4403** and no Docker call is made.
- The container must be running (code **4500** otherwise).
- The first record after a successful attach is always a `snapshot`.

### Server → browser

| `kind` | Payload | Meaning |
|---|---|---|
| `snapshot` | `state`, `messages`, `providers`, `models`, `proxyReady` | Full history from `get_state` + `get_messages`, plus the model list for the picker |
| `event` | `event` | One pi session event, forwarded verbatim (`message_start`, `message_update`, `tool_execution_start`, `agent_settled`, `extension_ui_request`, …) |
| `alive` | `isStreaming` | Sent after `agent_settled` |
| `stats` | `stats` | `get_session_stats` result (token + `contextUsage`), re-sent after every run and after a compaction |
| `error` | `code`, `message` | Non-fatal problem; the socket stays open unless the pi process died |
| `event` with `extension_ui_request` | `id`, `method`, … | A blocking dialog (`select`/`confirm`/`input`/`editor`) that **must** be answered with `ui_response`, or the run halts |

```json
{"kind":"snapshot","state":{"model":{"name":"DeepSeek V4 Pro"},"isStreaming":false,"thinkingLevel":"medium","sessionId":"abc123"},"messages":[{"role":"user","content":[{"type":"text","text":"hi"}]}]}
{"kind":"event","event":{"type":"message_update","usage":{},"assistantMessageEvent":{"type":"text_delta","contentIndex":0,"delta":"Hel"}}}
```

Events arrive between `message_start` and `message_end`; `message_end` carries
**the authoritative message**, so a client may discard anything it reconstructed
from deltas.

### Browser → server

| `kind` | Fields | Notes |
|---|---|---|
| `prompt` | `message`, `mode?`, `images?` | `mode` = `steer` \| `followUp`, required while pi is streaming. `images` = `[{type:"image",data:<base64>,mimeType}]`, max 4, 5 MB each, `png/jpeg/webp/gif` |
| `abort` | — | Stops the current run; answers once pi is idle |
| `refresh` | — | Forces a fresh `snapshot` |
| `set_model` | `provider`, `modelId` | Validated against the provider store; answers with a fresh `snapshot`. If pi answers *Model not found* the server restarts that target's pi process and closes the socket with **4500** so the client reconnects against a process that has loaded the new `models.json`. |
| `restart` | — | Closes the pi process (code **4500**); the next attach respawns it and reloads `models.json` |
| `ui_response` | `id`, plus `value` / `confirmed` / `cancelled` | Answers a blocking extension dialog. Never produces a `response` of its own. |
| `compact` | `instructions?` | Summarises the context now; rewrites history, so a fresh `snapshot` follows |
| `set_auto_compaction` | `enabled` | Turns automatic compaction on/off; answers with a fresh `snapshot` (`state.autoCompactionEnabled`) |

```json
{"kind":"prompt","message":"run the tests"}
{"kind":"prompt","message":"stop, use pnpm instead","mode":"steer"}
```

Anything else is ignored. Prompt size is capped at 256 KiB.

### Close codes

| Code | Meaning |
|---|---|
| 1000 | Normal close (viewer detached) |
| 4403 | Target not in allowlist |
| 4500 | Container not running / exec failed / pi process ended |

Closing the socket only drops a viewer. The `pi` process stays alive until
`CHAT_IDLE_MS` with nobody attached.

---

## GET /api/providers

The configured AI providers. **Keys are never returned** — only `apiKeyPreview`
with the first and last four characters.

**200**

```json
{
  "providers": [
    {
      "id": "anthropic",
      "label": "Anthropic",
      "type": "anthropic-messages",
      "baseUrl": "https://api.anthropic.com",
      "enabled": true,
      "models": [{ "id": "claude-sonnet-4-20250514", "contextWindow": 200000 }],
      "hasKey": true,
      "apiKeyPreview": "sk-a…f2a"
    }
  ]
}
```

---

## PUT /api/providers

Upsert one provider. Omitting `apiKey` (or sending an empty string) **keeps the
stored key**, so the browser never has to hold the secret to edit a provider.

```json
{
  "id": "openrouter",
  "label": "OpenRouter",
  "type": "openai-completions",
  "baseUrl": "https://openrouter.ai/api/v1",
  "apiKey": "sk-or-...",
  "models": [{ "id": "deepseek/deepseek-chat" }],
  "enabled": true
}
```

Validated server-side: slug shape, `http`/`https` only, no credentials in `baseUrl`,
single-line key, model list bounded and de-duplicated. See [AI-PROXY.md](AI-PROXY.md).

---

## DELETE /api/providers/:id

Removes the provider. It disappears from every container on the next sync.

---

## POST /api/providers/test

Calls the provider's `<baseUrl>/models` endpoint **with the real key, server-side**,
so the operator can verify credentials and auto-fill the model list.

```json
{ "id": "openrouter", "type": "openai-completions", "baseUrl": "https://openrouter.ai/api/v1" }
```

**200** — always, with a verdict:

```json
{ "ok": true, "status": 200, "models": [{ "id": "deepseek/deepseek-chat" }] }
{ "ok": false, "status": 401, "message": "upstream returned 401: invalid api key" }
```

---

## GET /api/files/:target

Lists one directory of the target's workspace. `path` is relative to the
container's own working directory; anything containing `..` is rejected with
`400 BAD_PATH`.

```
GET /api/files/ai-sandbox?path=src
```

```json
{
  "root": "/home/sandboxuser/workspace",
  "path": "src",
  "parent": "",
  "entries": [
    { "name": "components", "type": "dir", "size": null },
    { "name": "app.tsx", "type": "file", "size": null }
  ]
}
```

Directories are returned first, then alphabetically.

---

## GET /api/git/:target?limit=40&root=…&branch=…

Read-only git overview of the target's workspace, used by the side panel.

| Query | Meaning |
|---|---|
| `limit` | commits to return, clamped to 1–200 |
| `root` | which repository to show; must be one of the `roots` discovered under the workspace |
| `branch` | which branch's history to show; validated (`no leading -`, no `..`, no whitespace) |

```json
{
  "repo": true,
  "branch": "main",
  "upstream": "origin/main",
  "ahead": 2,
  "behind": 0,
  "dirty": 3,
  "repos": [
    { "root": "/work/fe", "name": "fe", "branch": "main", "ahead": 0, "behind": 0, "dirty": 3, "error": null },
    { "root": "/work/be", "name": "be", "branch": "dev", "ahead": 2, "behind": 0, "dirty": 0, "error": null }
  ],
  "branches": ["dev", "main"],
  "viewBranch": "main",
  "commits": [
    { "sha": "abc123…", "short": "abc123", "author": "nattakit", "date": "2 hours ago", "subject": "feat: proxy" }
  ],
  "error": null
}
```

A workspace that is not a repository, a missing `git` binary, or an unreachable
container is reported as `repo:false` plus `error` — never a 500.

---

## GET /api/git/:target/commit/:sha

`git show --stat` for one commit. `sha` must be 4–40 hex characters (`400 BAD_SHA`
otherwise); nothing else from the request reaches the argv.

```json
{ "sha": "abc123", "stat": "abc123 feat: proxy\n src/a.ts | 12 +++++--\n" }
```

The console never writes to a repository: every git command is a query, with a
fixed argv built server-side.

---

## POST /api/files/:target?name=report.pdf

Stages an uploaded attachment **inside the container** at
`/tmp/harness-uploads/<ts>-<sanitised-name>` and returns the path the agent can
read. The body is the raw bytes (`application/octet-stream`), max 16 MiB.

Deliberately not written into the workspace, so tagging a file never dirties the
operator's git status.

```json
{ "path": "/tmp/harness-uploads/lz9k2-report_final.pdf", "bytes": 1048576, "name": "lz9k2-report_final.pdf" }
```

---

## GET /api/knowledge

Every stored document, in full. These are the operator's own instructions —
unlike providers there is nothing to mask. See [KNOWLEDGE.md](KNOWLEDGE.md).

```json
{
  "docs": [
    {
      "id": "team-coding-rules",
      "title": "Team coding rules",
      "description": "Use when writing or reviewing code in this project",
      "content": "## Rules\n\n- TypeScript strict\n",
      "tags": ["backend"],
      "apply": "on-demand",
      "enabled": true,
      "updatedAt": "2026-02-01T10:00:00.000Z"
    }
  ],
  "storage": { "path": "/data/knowledge.json", "writable": true, "error": null },
  "published": { "skills": 1, "always": 0 }
}
```
`published` counts enabled documents per apply mode — what the *next* sync will
write, not what is currently inside a container.

---

## PUT /api/knowledge

Upsert one document. Body:
`{ id?, title, description?, content, tags?, apply?, enabled? }`

- `id` is optional; when absent or blank it is derived from `title`
  (`^[a-z0-9][a-z0-9-]{0,47}$`, de-duplicated with `-2`, `-3`, …).
- `apply` is `on-demand` (skill, default) or `always` (system prompt).
- `description` is forced to one line and capped at 500 chars; blank = first
  readable line of `content`.
- The document is stored, then republished into every allowlisted container and
  the running chat processes are restarted (pi loads skills and
  `APPEND_SYSTEM.md` only at startup).

**200**

```json
{
  "doc": { "id": "team-coding-rules", "…": "…" },
  "published": [
    { "target": "ai-sandbox", "path": "/home/sandboxuser/.pi/agent", "skillCount": 1, "alwaysCount": 0, "requiredCount": 0, "error": null }
  ]
}
```

`requireRead: true` is accepted only together with `apply: "on-demand"`; it is
ignored for `always` documents (they are in the system prompt already).

`published[].error` is set per target when Docker is unreachable; the save still
succeeds (the document is stored). Retry with `POST /api/knowledge/sync`.

---

## DELETE /api/knowledge/:id

Removes the document, its `skills/kb-<id>` directory, and — when it was the last
`always` document — the harness block in `APPEND_SYSTEM.md`. `404`
`KNOWLEDGE_NOT_FOUND` when the id is unknown. Returns `{ ok: true, published }`.

---

## POST /api/knowledge/upload

Import a text file as a document. Raw bytes in the body
(`application/octet-stream`), filename in the query:

```bash
curl -X POST --data-binary @rules.md \
  'http://localhost:2001/api/knowledge/upload?name=rules.md'
```

- UTF-8 text only. A NUL byte or invalid UTF-8 → **415 `NOT_TEXT`**; empty →
  **400 `EMPTY_FILE`**; over 4 MiB → **413 `TOO_LARGE`**.
- Markdown frontmatter is honoured (`title`, `description`, `apply`,
  `require-read`, `tags`, `id`) and stripped from the body — see
  [KNOWLEDGE.md](KNOWLEDGE.md) § Uploading a file.
- Uploading the same filename again updates the document it created before.
- Publishes immediately, like `PUT`.

```json
{ "doc": { "id": "rules", "…": "…" }, "replaced": true, "published": [ … ] }
```

---

## POST /api/knowledge/sync

Republishes without changing anything, e.g. after a container was started again.
Returns `{ published }`.

---

## ALL /api/ai/:providerId/*

The AI proxy. `pi` inside a container points its `baseUrl` here and holds only a
placeholder token.

- Auth: `Authorization: Bearer hx_…` or `x-api-key: hx_…`. A token that does not
  belong to an allowlisted target gets **401** and no upstream call is made.
- The path after `:providerId` is appended to the provider's `baseUrl`, so
  `/api/ai/openrouter/chat/completions` → `https://openrouter.ai/api/v1/chat/completions`.
- The placeholder is replaced with the real key (`Bearer` for `openai-completions`,
  `x-api-key` for `anthropic-messages`).
- The response is streamed through untouched (SSE works), with
  `content-length`/`content-encoding` stripped because `fetch` already decoded it.

| Status | Meaning |
|---|---|
| 401 | unknown/invalid placeholder token |
| 404 | provider unknown or disabled |
| 502 | upstream unreachable |

---

## GET /preview/:container/:port/*  ·  Host: `<container>-<port>.<PREVIEW_DOMAIN>`

Proxy to a port inside an allowlisted container (docs/PREVIEW.md). Both forms do
the same thing; the Host form needs no rewriting, the path form works behind any
proxy. `403 TARGET_NOT_ALLOWED` for a name outside the allowlist, `502
PREVIEW_FAILED` when the port is unreachable, `404` when `PREVIEW=0`.

---

## GET /api/workspaces

Containers the console created itself (docs/WORKSPACES.md). Names are always
`harness-ws-<name>`; the list is the harness registry

```json
{
  "workspaces": [
    { "name": "demo", "container": "harness-ws-demo", "template": "default",
      "image": "ai-sandbox:latest", "volume": "harness-ws-demo-data",
      "createdAt": "…", "running": true, "error": null }
  ],
  "templates": [ { "id": "default", "label": "Default", "image": "ai-sandbox:latest",
                   "cpus": 2, "memoryMb": 4096, "pidsLimit": 1024 } ],
  "max": 32,
  "network": "harness-net",
  "preview": { "enabled": true, "domain": "localhost", "pathPrefix": "/preview/" }
}
```

---

## POST /api/workspaces

Body: `{ "name": "demo", "template": "default" }`. The client never sends an
image or a Docker config — those come from the server-side template.

**201/200**

```json
{ "workspace": { "…": "…" }, "running": true,
  "sync": { "models": [ … ], "knowledge": [ … ], "policy": [ … ] } }
```

Errors: `400 BAD_WORKSPACE_NAME` / `UNKNOWN_TEMPLATE`, `409 WORKSPACE_EXISTS` /
`CONTAINER_EXISTS` / `TOO_MANY_WORKSPACES`. A failure after the container was
created removes it again, so the name never gets stuck.

---

## DELETE /api/workspaces/:name?purge=1

Removes the container (and, with `purge=1`, its data volume). Only registry
entries can be addressed → `404 WORKSPACE_NOT_FOUND` otherwise.

---

## POST /api/workspaces/:name/start · /stop

Start/stop one managed workspace. The chat process is dropped first so `stop`
cannot be blocked by a live `pi`.

---

## GET /api/policy

Rules that are injected into the running agent's system prompt on every turn
(docs/POLICY.md).

```json
{
  "rules": [
    { "id": "safety", "title": "Safety rules", "content": "- ห้ามลบไฟล์โดยไม่ถาม",
      "enabled": true, "updatedAt": "2026-12-04T03:40:00.000Z" }
  ],
  "storage": { "path": "/data/policy.json", "writable": true, "error": null },
  "live": true,
  "maxRules": 32
}
```

`live` is true when at least one enabled rule will be injected.

---

## PUT /api/policy

Upsert. Body: `{ id?, title, content, enabled? }` (id derived from the title when
absent; 400 `BAD_POLICY` / `BAD_POLICY_ID`, 409 `TOO_MANY_RULES`).

```json
{ "rule": { "id": "safety", "…": "…" }, "restart": false, "published": [ … ] }
```

`restart` is true only when the presence of policy changed (none → some, or the
last rule removed), because that is when the extension must be (un)loaded. A text
edit publishes `harness-policy.md` and takes effect on the agent's next message
without restarting anything.

---

## DELETE /api/policy/:id

Removes a rule (`404 POLICY_NOT_FOUND` otherwise) and republishes. Returns
`{ ok: true, restart, published }`.

---

## POST /api/policy/sync

Republishes without editing — e.g. after a container was down during a save.
Returns `{ published }`.

---

## GET /api/usage?days=30

Token and cost report, computed from `/data/usage.jsonl` (docs/USAGE.md).
`days` is clamped to 1–365. Days are bucketed in `USAGE_TZ`, oldest first, and
zero-filled.

```json
{
  "range": { "days": 30, "from": "2026-11-05", "to": "2026-12-04", "timeZone": "Asia/Bangkok" },
  "totals": {
    "today":  { "key": "today",  "requests": 12, "errors": 0, "input": 12000, "output": 3000,
                "cacheRead": 4000, "cacheWrite": 0, "tokens": 19000, "usd": 0.0123,
                "unpricedRequests": 0 },
    "last7": { "…": "…" }, "last30": { "…": "…" }, "all": { "…": "…" }
  },
  "days": [ { "key": "2026-11-05", "requests": 0, "tokens": 0, "usd": 0, "…": "…" } ],
  "byModel": [ { "provider": "openrouter", "model": "openai/gpt-4o-mini",
                 "requests": 12, "tokens": 19000, "usd": 0.0123, "unpricedRequests": 0, "…": "…" } ],
  "byTarget": [ { "key": "ai-sandbox", "…": "…" } ],
  "unpriced": [ { "provider": "groq", "model": "llama-3.3-70b", "requests": 2, "tokens": 800 } ],
  "budget": { "dailyUsd": 2, "monthlyUsd": 40, "todayUsd": 0.31, "monthUsd": 6.2,
              "dailyPct": 15.5, "monthlyPct": 15.5, "level": "ok", "warnings": [] },
  "entries": 128, "malformed": 0,
  "storage": { "path": "/data/usage.jsonl", "writable": true, "error": null, "bytes": 21880 },
  "pricing": { "source": "https://openrouter.ai/api/v1/models", "fetchedAt": "2026-12-04T01:00:00.000Z", "models": 340 }
}
```

`usd` is `null` per entry when no price matched — the report counts those under
`unpricedRequests` instead of reporting them as free.

---

## GET /api/usage/balance?refresh=1

Credit remaining, read from the providers that expose an endpoint (docs/USAGE.md
§ Credit remaining). Cached for `BALANCE_TTL_MS`; `refresh=1` forces a check.

```json
{
  "checkedAt": "2026-12-04T03:20:00.000Z",
  "entries": [
    { "provider": "openrouter", "label": "OpenRouter", "kind": "openrouter",
      "currency": "USD", "remaining": 16.5, "used": 3.5, "limit": null,
      "freeTier": false, "error": null },
    { "provider": "deepseek", "label": "DeepSeek", "kind": "deepseek",
      "currency": "CNY", "remaining": 110.55, "used": null, "limit": null, "error": null }
  ],
  "unsupported": [ { "provider": "openai", "label": "OpenAI" } ]
}
```

Never 500: a vendor that fails becomes an entry with `error` set, and a provider
with no endpoint appears under `unsupported` (estimate-only).

---

## PUT /api/usage/budget

Set the USD ceilings. `null`, `0` or `""` disables a limit.

```json
{ "dailyUsd": 2, "monthlyUsd": 40 }
```

**200** `{ "budget": { … }, "status": { "level": "ok", "todayUsd": 0.31, … } }`,
**400** `BAD_BUDGET` for a negative or non-numeric value.

---

## POST /api/usage/pricing/refresh

Re-fetches the price catalogue from `PRICING_SOURCE` (OpenRouter by default) and
caches it at `PRICING_FILE`.

```json
{ "ok": true, "source": "https://openrouter.ai/api/v1/models", "fetchedAt": "…", "models": 340, "error": null }
```

**502** with `ok:false` and `error` when the upstream is unreachable or returns no
prices; the previous catalogue stays in place.

---

## Error codes

| Code | HTTP/WS | Cause |
|---|---|---|
| `TARGET_NOT_ALLOWED` | 403 / 4403 | Name absent from `TARGET_CONTAINERS` |
| `BAD_SESSION_NAME` | 400 / 4400 | Failed name validation |
| `SESSION_NOT_FOUND` | 404 / 4404 | Not in `tmux list-sessions` |
| `CONTAINER_NOT_RUNNING` | 409 / 4500 | Inspect says not running |
| `DOCKER_UNREACHABLE` | 503 / 4500 | Proxy or daemon down |
| `EXEC_FAILED` | 500 / 4500 | `exec` create or start failed |
| `BAD_PROVIDER_ID` / `BAD_BASE_URL` / `BAD_API_KEY` | 400 | Provider config rejected |
| `PROVIDER_NOT_FOUND` | 404 | Unknown or disabled provider |
| `BAD_TOKEN` | 401 | Placeholder token does not belong to any target |
| `MODEL_NOT_CONFIGURED` | — / WS `error` | `set_model` asked for a model not in the store |
| `SESSION_ENDED` | — / 4500 | The `pi --mode rpc` process exited |
| `PROMPT_FAILED` | — | `prompt` was rejected by pi (see `message`) |
| `BAD_KNOWLEDGE` / `BAD_KNOWLEDGE_ID` / `BAD_KNOWLEDGE_TAG` | 400 | Knowledge document rejected |
| `BAD_FILENAME` / `EMPTY_FILE` | 400 | Upload without a usable name, or a zero-byte body |
| `NOT_TEXT` | 415 | Upload is not UTF-8 text (PDF/DOCX/image) |
| `TOO_LARGE` | 413 | Upload exceeds 4 MiB |
| `KNOWLEDGE_NOT_FOUND` | 404 | Unknown knowledge id |
| `TOO_MANY_KNOWLEDGE` | 409 | More than 64 documents |
| `BAD_POLICY` / `BAD_POLICY_ID` | 400 | Policy rule rejected |
| `POLICY_NOT_FOUND` | 404 | Unknown policy id |
| `TOO_MANY_RULES` | 409 | More than 32 policy rules |
| `PREVIEW_FAILED` | 502 | Preview upstream unreachable / container not running |
