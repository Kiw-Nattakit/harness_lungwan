# SPEC — Harness_LungWan

Web console that attaches a browser terminal to an **already-running** `pi` session inside
an existing Docker container.

- Version: 0.1 (Phase 1)
- Status: specification — implementation not started
- Author: derived from operator requirements, 2026-02

---

## 1. Problem

The operator runs AI coding sessions like this:

```bash
docker exec -it ai-sandbox tmux     # then: pi
```

`pi` runs inside the container, in `tmux`, scoped to `/home/sandboxuser/workspace` — which
is bind-mounted from the host. Everything works; the only gap is that reaching it requires
a local shell.

**Goal:** add a web page that attaches to that same tmux session and renders it in the
browser. Nothing about the existing container, image, `tmux.conf`, or `pi` setup changes.

## 2. Non-goals (explicitly out of scope)

These were considered and rejected for Phase 1:

| Not doing | Why |
|---|---|
| Creating / deleting containers | Operator starts containers themselves; out of scope |
| Running an AI model in the web app | The AI lives in the target container, not here |
| Bundling `pi` / an LLM SDK into `harness-web` | Would duplicate and diverge from the real session |
| ~~API keys in `harness-web`~~ | **amended, see §2.2** — keys are held by the harness, never by a container |
| `pi --mode rpc` chat UI | ~~Would create a *second*, separate session instead of mirroring the real one~~ — **amended, see §2.1** |
| Docker-in-Docker | Unnecessary once container creation is out of scope |
| Folder picker for host paths | The workspace is already the container's bind mount |
| Mounting/relaxing the target container's scope | Existing scope is already correct |
| Auth / multi-user | Single operator, localhost-only (see OPEN-QUESTIONS) |

### 2.1 Amendment — native chat (operator request)

The operator asked for the session to be usable *from the web page*, answering inside
the browser instead of embedding a terminal. The mirror-only architecture could not
deliver that, so a second surface was added:

- **Chat** — `pi --mode rpc` via `docker exec` (TTY **off**: a TTY echoes stdin and
  rewrites the protocol stream). The browser renders messages, streaming text and tool
  cards natively.
- **Terminal** — the original tmux mirror, unchanged, still available as a tab.

This does create a second pi process per target, exactly the cost that was originally
rejected. It is contained by:

- a **different, persistent session id** (`--session-id webchat`), so the two processes
  never write the same session file;
- one process per target shared by all viewers, reaped after `CHAT_IDLE_MS`;
- the container allowlist still being the only source of container identity.

Full design and trade-offs: [docs/CHAT.md](docs/CHAT.md). The non-goal "Running an AI
model in the web app" still holds — the model runs inside the target container; the
harness only relays a protocol and renders it.

### 2.2 Amendment — multi-provider AI config (operator request)

The operator wants several AI vendors configured in the web app and a model chosen
per chat. That requires credentials somewhere, which §4.1 previously forbade.

**Decision: the harness holds them, the containers never do.** Real keys live in
`/data/providers.json` (0600, docker volume, gitignored). Each target container's
`models.json` carries only a placeholder token plus `baseUrl = <harness>/api/ai/<id>`;
the harness swaps in the real key on the way out.

This is the narrowest relaxation that satisfies "the AI must not be able to read the
credential", which rules out `docker exec -e` and `--api-key` entirely (the sandbox
agent has a shell). Full threat model: [docs/AI-PROXY.md](docs/AI-PROXY.md);
control: [docs/SECURITY.md](docs/SECURITY.md) G6.

### 2.3 Amendment — chat-only (terminal removed)

The operator no longer wants a terminal surface: the web page is the product, and
`tmux attach` was an implementation detail of Phase 1. Consequences:

- `WS /api/terminal/:target/:session`, `lib/session-name.ts`, `lib/attach.ts` and
  the tmux branch of auto-provisioning are **deleted**.
- `GET /api/targets` no longer runs `tmux list-sessions`; a target image needs no
  tmux and no TUI.
- `TMUX_SESSIONS` / `TMUX_COMMAND` are gone from configuration.
- The blocks in §3, §4.3, §5 and §8 that describe `tmux attach` are superseded by
  [docs/CHAT.md](docs/CHAT.md). The scope-containment reasoning in §6 is unchanged
  and now applies to the chat process.
- Because extension dialogs would otherwise block a run forever without a
  terminal to answer them, the chat implements `extension_ui_request` /
  `extension_ui_response` (docs/CHAT.md § Extension dialogs).

## 3. Architecture

```
┌─ Host ────────────────────────────────────────────────────────────┐
│                                                                   │
│  ┌─ container: ai-sandbox  (ALREADY RUNNING — NOT MODIFIED) ────┐ │
│  │   tmux server                                                │ │
│  │     └─ session "pi" → pi TUI                                 │ │
│  │   workspace: /home/sandboxuser/workspace (existing mount)    │ │
│  └──────────────────────────────────────────────────────────────┘ │
│              ▲                                                    │
│              │ docker exec -it <c> tmux attach -t <s>             │
│              │ (WebSocket ↔ standard streams)                     │
│  ┌───────────┴──────────────────────────────────────────────┐     │
│  │ container: harness-web         (NEW — contains NO AI)    │     │
│  │   Node 24 + Hono  →  React (built assets, static)        │     │
│  │   REST: /api/targets, /api/health                        │     │
│  │   WS:   /api/terminal/:target/:session                   │     │
│  │   dockerode → DOCKER_HOST=tcp://docker-proxy:2375        │     │
│  └────────────┬─────────────────────────────────────────────┘     │
│               ▼                                                   │
│  ┌─ container: docker-proxy (tecnativa/docker-socket-proxy) ───┐  │
│  │   CONTAINERS=1  EXEC=1  POST=1  (everything else 0)        │  │
│  └────────────┬───────────────────────────────────────────────┘  │
│               ▼ /var/run/docker.sock (host)                       │
│            Docker Engine                                          │
└───────────────────────────────────────────────────────────────────┘
```

### 3.1 Why mirror tmux instead of a structured chat UI

The operator's requirement is *"everything stays the same, don't rethink anything."*
Attaching to the real tmux session means:

- The `pi` process being used is the same one the operator already has running.
- Context, session tree, `/resume`, skills, subagents, and model selection are unchanged.
- Mouse support, prefix `C-a`, splits, and 256-colour output all behave as configured.
- The web app needs no knowledge of `pi` at all — it relays bytes.

A structured `pi --mode rpc` UI was evaluated and rejected: `docker exec` would start a
*second* `pi` process with separate context, so it would not be "the same as before."

### 3.2 Transport

`docker exec` with `stdin`, `stdout`, `tty: true` and Docker's hijacked connection gives a
raw byte stream. tmux in a TTY speaks terminfo (`xterm-256color`) over that stream. The
browser side is `xterm.js`, which consumes/produces the same escape sequences.

Consequence: WebSocket frames are **binary terminal bytes**, not JSON. JSON is used only
on the REST endpoints.

## 4. Components

### 4.1 harness-web (new)

Single container, two build stages:

- Stage 1: build the React frontend to static assets.
- Stage 2: Node 24 runtime; Hono serves both `/api/*` and the static assets.

Holds **no** AI credentials, **no** `pi` binary, **no** model configuration.

### 4.2 docker-proxy (new)

`tecnativa/docker-socket-proxy`, replicating the operator's existing "no root" preference.
Required grants:

| Var | Value | Needed for |
|---|---|---|
| `CONTAINERS` | `1` | list + inspect targets, exec |
| `EXEC` | `1` | creating the exec instance |
| `POST` | `1` | **required for exec** — see SECURITY.md §2 |
| `PING`/`VERSION`/`EVENTS` | `1` | start-up health (proxy default) |
| everything else | `0` | images, volumes, build, swarm, secrets, auth |

**`POST=1` is load-bearing and is the main security caveat.** The HAProxy ruleset gates on
path prefix, and `/exec` requires POST. Enabling `POST` also unblocks other POST endpoints
that share an enabled prefix (`/containers/...`), which is why an application-level guard
is mandatory — see [docs/SECURITY.md](docs/SECURITY.md).

### 4.3 ai-sandbox (existing — unchanged)

No changes. No new mounts, no rebuild, no label requirement, no `tmux.conf` edit.

## 5. Data flow — attach sequence

1. Browser opens `/`, frontend calls `GET /api/targets`.
2. Server reads the configured container list, verifies each via `dockerode`
   (`inspect`), and lists tmux sessions with
   `exec: tmux list-sessions -F '#{session_name}'`.
3. Browser opens `WS /api/terminal/:target/:session`.
4. Server resolves `:target` **against the allowlist only** (never from the URL directly to
   Docker), then:
   - `container.exec({ Cmd: ["tmux","attach","-t",session], AttachStdin: true, AttachStdout: true, AttachStderr: true, Tty: true })`
   - `exec.start({ hijack: true, stdin: true })` → duplex stream
5. Bytes are relayed unchanged in both directions until either side closes.
6. On WS close / error → destroy the exec stream (this detaches tmux; it does not kill
   `pi`). The tmux session survives.

**Important:** `tmux attach` fails with *"not a terminal"* unless `Tty: true` is set. It
also attaches to an existing session; a second client attaches as a second viewer.

Multiple simultaneous viewers on one session is accepted (single operator).

## 6. Scope containment

The requirement is that a session cannot escape its workspace. That containment is
**already provided by the existing container**, and this project must not weaken it:

- No new bind mounts are introduced into the target container.
- `harness-web` never mounts the host workspace.
- The only host resources reachable are: the project list (read/exec on named containers)
  and the workspace as already defined.
- Container identity: `harness-web` must **not** receive the host Docker socket directly;
  it talks to `docker-proxy` on a private network.

## 7. Configuration

Environment-driven, so no target container needs a label:

```ini
TARGET_CONTAINERS=ai-sandbox         # comma-separated allowlist
TMUX_SESSIONS=pi                     # comma-separated hint (empty = discover at runtime)
DOCKER_HOST=tcp://docker-proxy:2375  # never the unix socket
PORT=2001
```

An arbitrary container name in the URL must be rejected with `403` — the allowlist is the
only source of container identity. See [docs/SECURITY.md](docs/SECURITY.md) §3.

## 8. Failure modes

| Situation | Expected behaviour |
|---|---|
| Target container not running | `/api/targets` reports `running:false`; UI disables attach |
| tmux server not running in target | `tmux list-sessions` exits non-zero → UI shows "no tmux sessions" |
| Named session missing | Attach returns an error; UI shows it and refreshes the list |
| WS drops mid-session | `pi` keeps running; reattach resumes the same tmux session |
| Proxy unreachable | Health endpoint fails; UI shows a Docker connectivity error |
| Target name not in allowlist | `403`, no Docker call made |

## 9. Phase plan

**Phase 1 — attach & type.** Target list from config, single tmux attach per browser tab,
resize handling, reconnect. Spec in [docs/PHASE-1.md](docs/PHASE-1.md).

**Phase 2 — deferred, decide after real use.** Recorded in
[docs/OPEN-QUESTIONS.md](docs/OPEN-QUESTIONS.md).
