# API — Harness_LungWan

Base: `http://localhost:2001`
All REST responses are JSON. All errors share the shape:

```json
{ "error": { "code": "TARGET_NOT_ALLOWED", "message": "target 'foo' is not in TARGET_CONTAINERS" } }
```

No endpoint accepts a Docker `HostConfig`, `Binds`, `Privileged`, `CapAdd`, or a
client-supplied command string. See [SECURITY.md](SECURITY.md) G1–G4.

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
