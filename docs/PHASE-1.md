# PHASE 1 — Attach and type

> **Superseded (chat-only).** Phase 1 built a browser terminal mirroring a live
> `tmux` session. The operator has since removed that surface: the console is
> chat-only. Acceptance criteria AC2–AC8 and everything under §2.2–§2.4 describe
> the deleted terminal feature and are kept only as history. Current behaviour is
> documented in [CHAT.md](CHAT.md); the amendment is SPEC.md §2.3.

Scope: a browser page that lists configured target containers and attaches an `xterm.js`
terminal to a live tmux session inside them.

## 1. Acceptance criteria

| # | Criterion | Verify by |
|---|---|---|
| AC1 | Page lists targets from `TARGET_CONTAINERS` with running state | `GET /api/targets` |
| AC2 | tmux sessions are discovered per target, not assumed | `tmux list-sessions` via exec |
| AC3 | Clicking a session opens a terminal showing the live `pi` TUI | manual: text, colours, cursor |
| AC4 | Typing in the browser appears in the real tmux session | manual: type in browser, check other attach |
| AC5 | Mouse wheel scrolls; `C-a` prefix works; 256 colours render | manual |
| AC6 | Resizing the browser window resizes the tmux pane | manual: resize, run `stty size` |
| AC7 | Closing the tab detaches; `pi` keeps running | `tmux ls` still shows the session |
| AC8 | Reopening reattaches to the same session with prior output intact | manual |
| AC9 | A container name outside the allowlist returns `403` and never reaches Docker | `curl` assertion in test |
| AC10 | `harness-web` image contains no `pi` binary and no model credentials | `docker run --rm harness-web which pi` → empty |

## 2. Work breakdown
### 2.1 Infrastructure

- `compose.yaml`: `docker-proxy` + `harness-web`, private network, `127.0.0.1:2001:2001`.
- `.env.example` with `TARGET_CONTAINERS`, `TMUX_SESSIONS`, `PORT`.
- `Dockerfile` (multi-stage): build web → copy `dist` into Node 24 runtime.
- Non-root user in the runtime stage.

### 2.2 Server (`server/`)

Hono on `@hono/node-server`, with `@hono/node-ws` for the WebSocket.

- `src/lib/docker.ts` — `dockerode` client from `DOCKER_HOST`; helper to `inspect` and to
  `exec` with `Tty: true`.
- `src/lib/targets.ts` — allowlist parsing + `resolveTarget()` guard (SECURITY G1).
- `src/lib/session-name.ts` — tmux name validation (SECURITY G3).
- `src/routes/targets.ts` — `GET /api/targets`.
- `src/routes/terminal.ts` — `WS /api/terminal/:target/:session`.
- `src/routes/health.ts` — `GET /api/health` (proxy reachability).

Relay loop, in both directions, byte-for-byte:

```
ws.on("message", (data, isBinary) => execStream.write(data))
execStream.on("data", (chunk) => ws.send(chunk, { binary: true }))
```

Handle: `execStream`/`ws` error, either side closing, and `ws.close` →
`execStream.end()` (do **not** `kill` the container or session).

### 2.3 Web (`web/`)

Vite + React + TypeScript.

- `components/TargetList.tsx` — cards with running badge + session buttons.
- `components/TerminalView.tsx` — `xterm` + `xterm-addon-fit`; opens the WS; wires
  `onData` → `socket.send`, `socket.onmessage` → `term.write`.
- `hooks/useTerminalSocket.ts` — connect / reconnect with backoff.
- Resize: `FitAddon.fit()` on `ResizeObserver`; send terminal size so the server can call
  `exec.resize({ h, w })`. **Required for correct tmux layout** — without it tmux keeps
  the default 80×24.

### 2.4 Terminal emulation details that commonly break

- `term.options.allowProposedApi` not needed; ensure `convertEol: false`.
- `cursorBlink: true`, `scrollback: 5000`, `fontFamily` a **monospace** stack.
- Send UTF-8 bytes; Node `Buffer` → `Uint8Array` for `ws.send`.
- `exec.resize` must use `{ h: rows, w: cols }` (Docker's field order, not cols-first).
- Do not add `\r` translation anywhere — tmux handles it.

## 3. Tests

**Unit (runnable in this repo, no Docker needed):**

- `resolveTarget()` — allowlist hit/miss, whitespace, case sensitivity, `403` path.
- `validateSessionName()` — rejects `;`, `$`, spaces, empty, too long; accepts `pi`,
  `pi-2`, `work_1`.
- allowlist parsing from a comma string with stray spaces.

**Integration (requires Docker — NOT runnable in the current sandbox):**

- attach to a real container, assert bytes flow both ways, assert AC7/AC8.
- Mark these `test:docker` and document that they need a live daemon.

## 4. Deliverables

```
compose.yaml
Dockerfile
.env.example
docs/{SECURITY,API,PHASE-1,OPEN-QUESTIONS}.md
server/…   Hono + dockerode + ws relay
web/…      Vite + React + xterm
```

## 5. Out of scope for Phase 1

Creation/deletion of containers, structured chat UI, `pi --mode rpc`, image attach, session
resume UI, user accounts, HTTPS termination. See [OPEN-QUESTIONS.md](OPEN-QUESTIONS.md).

## 6. Verified during implementation

What was actually executed, and what was not.

### Verified (no Docker daemon required)

| Check | Command | Result |
|---|---|---|
| Guard unit tests | `npm --prefix server test` | **54/54 pass** |
| AI proxy + provider store | `server/test/ai-proxy.test.ts` | 20/20 pass |
| JSONL framing (LF-only, UTF-8 split, CRLF) | `server/test/jsonl.test.ts` | 7/7 pass |
| RPC command correlation + streaming state | `server/test/pi-rpc.test.ts` | 8/8 pass |
| Proxy overlay assertions | `python3 proxy/test_overlay.py` | **20/20 pass** |
| Server type-check | `npx tsc --noEmit -p server` | clean |
| Frontend type-check + build | `npx tsc --noEmit && npx vite build` | built (462 kB js / 17.8 kB css) |
| Server boots and listens | `node --experimental-strip-types src/index.ts` | `listening on :PORT` |
| `GET /` (SPA) | curl | `200` |
| `GET /api/health` with daemon down | curl | `503 {"ok":false,"docker":{"reachable":false}}` |
| `GET /api/targets` with daemon down | curl | `200`, `inspectError: "connect ECONNREFUSED"` |
| WS non-allowlisted target | ws client | close **4403**, no Docker call made |
| WS bad session name | ws client | close **4400** |
| WS allowlisted, daemon dead | ws client | close **4404**, **4500** |
| Chat: snapshot → prompt → stream → refresh | ws client against a real `pi --mode rpc` | messages rebuilt, `agent_settled` clears streaming |
| Chat: tool cards | same, with a real `bash` tool call | `tool_execution_start/update/end` received and reduced |
| Chat: `tool_execution_update` with empty `content` | same | does not clobber prior partial output |
| Proxy: placeholder token → real key at upstream | curl against a fake upstream | key substituted, placeholder absent |
| Proxy: SSE passthrough | same | `data:` chunks arrive incrementally |
| Proxy: wrong token / unknown provider | curl | 401 / 404 |
| `GET /api/providers` masking | curl | no key in the response |
| `PUT /api/providers` with blank key | curl | stored secret preserved |
| Provider file perms + validation | shell + curl | `0600`, bad input rejected |

### NOT verified — requires a live Docker daemon

- Actual `docker exec` attach to tmux, byte relay in both directions (AC3–AC8).
- Actual `docker exec` spawn of `pi --mode rpc` for the chat surface (verified
  against a **local** pi process instead — the exec hop itself is untested).
- `exec.resize` correctness against a real tmux pane.
- The proxy overlay against a real daemon (only the rule semantics are tested).
- `docker compose up --build` end-to-end.
- `docker exec tee` write of `models.json` into a target container.
- A target container reaching `/api/ai/*` over the chosen network (N1/N2/N3).
- `pi` consuming a harness-published `models.json` and calling through the proxy.

### Implementation note: cold start is ~8s

`import("dockerode")` takes ~6.4s because it eagerly loads `ssh2` and `protobufjs`.
Combined with Hono startup, the server listens **~8s after launch**. This is not a bug,
but any health check or `start_period` must allow for it — do not use a 5s timeout when
proving the server is up, or it will look hung when it is merely slow to import.

If startup time becomes a problem, import `dockerode` lazily (inside first use) instead of
at module top level. That was deliberately not done yet to keep the guard in
`lib/docker.ts` fail-fast.
