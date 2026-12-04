# SECURITY — Harness_LungWan

Grounded in the actual `tecnativa/docker-socket-proxy` HAProxy ruleset
(`system_files/usr/local/etc/haproxy/haproxy.cfg.template`), not in its README summary.

## 1. Root boundary — what actually protects what

The operator's containment requirement is: *a session must not escape its workspace.*

That boundary is **provided by the existing `ai-sandbox` container**, specifically:

- The bind mount of the host workspace into `/home/sandboxuser/workspace`
- The absence of any other host mount in that container

`Harness_LungWan` adds **no** mounts to the target container and does not change its
capabilities. Therefore the boundary is preserved if and only if:

1. `harness-web` cannot create new containers, and
2. `harness-web` only ever `exec`s into allowlisted containers.

Both are enforced below. Point 1 is why container creation was removed from scope.

## 2. What the proxy does and does not guarantee

### 2.1 The gating rule

The real ruleset contains:

```haproxy
http-request deny unless METH_GET || { env(POST) -m bool }

http-request allow if { path,url_dec -m reg -i ^(/v[\d\.]+)?/containers } { env(CONTAINERS) -m bool }
http-request allow if { path,url_dec -m reg -i ^(/v[\d\.]+)?/exec }       { env(EXEC) -m bool }
http-request deny
```

Two facts follow directly:

- Rules match on **URL prefix only** (`^/containers`, `^/exec`). They are not per-method
  and not per-sub-path.
- `POST` is a **global** gate, not scoped to `/exec`.

### 2.2 The consequence

`docker exec` needs `POST /containers/{id}/exec` and `POST /exec/{id}/start`. So `POST=1`
is unavoidable for this feature.

With `CONTAINERS=1` + `POST=1`, **upstream's ruleset also permits**:

- `POST /containers/create`
- `POST /containers/{id}/update`
- `POST /containers/{id}/rename`, `.../archive`, `.../export`

**The `ALLOW_START` / `ALLOW_STOP` / `ALLOW_RESTARTS` knobs do NOT prevent this.** Their
regexes are `/containers/<id>/(start|stop|restart|kill)`. The path `/containers/create`
never matches them, so evaluation continues to the broad `^/containers` prefix rule, which
`CONTAINERS=1` enables.

This is not speculation — upstream's own test asserts it:

```python
# tests/test_service.py::test_exec_permissions
with proxy_factory(CONTAINERS=1, EXEC=1, POST=1) as container_id:
    allowed_calls = [("exec", container_id, "ls")]
    forbidden_calls = []          # <-- `docker run` is NOT forbidden
```

and `test_container_permissions` (CONTAINERS=1 only) lists `("run", "--rm", "alpine")` as
forbidden only because `POST` was unset in that particular fixture.

### 2.3 The fix: an explicit deny overlay

`proxy/deny-overlay.cfg` is spliced into the upstream HAProxy template **before** the allow
rules, so the deny short-circuits first. `proxy/Dockerfile` performs the injection and
fails the build if the anchor line or the injected block is missing.

Net effect:

| Path | Upstream alone | With overlay |
|---|---|---|
| `POST /containers/create` | **allowed** | denied **unless** `?name=harness-ws-*` (§2.5) |
| `DELETE /containers/{id}` | **allowed** | denied |
| `POST /containers/{id}/kill` | **allowed** | denied |
| `POST /containers/{id}/exec` | allowed | allowed |
| `POST /exec/{id}/start`, `/resize` | allowed | allowed |
| `GET /containers/json`, `/{id}/json` | allowed | allowed |

Regression test: `python3 proxy/test_overlay.py` — 12 deny + 8 allow assertions, runs
without Docker.

### 2.5 Relaxation — managed workspaces (`harness-ws-*`)

The operator wanted to create project containers from the web instead of by hand.
That is the only reason the harness is allowed to *create* anything, and it is
scoped by a **namespace enforced in the proxy**, not by trusting the app:

```haproxy
# proxy/allow-workspaces.cfg — injected BEFORE the global method gate
http-request allow if { url -m reg ... /containers/create\?.*name=harness-ws-[a-z0-9-]+ }
http-request allow if { path -m reg ... /containers/harness-ws-[a-z0-9-]+/(start|stop)$ }
http-request allow if METH_DELETE { path -m reg ... /containers/harness-ws-[a-z0-9-]+$ }
http-request allow if METH_DELETE { path -m reg ... /volumes/harness-ws-[a-z0-9-]+-data$ }
```

Why *before* the gate: upstream starts with `deny unless METH_GET || POST`, so a
`DELETE` would never reach a later rule. The Dockerfile injects this block before
that line and **fails the build** if the order is wrong (it asserts the allow line
number is lower than the gate's).

What this does and does not guarantee:

| | |
|---|---|
| ✅ `POST /containers/create?name=evolution` (or any other name) | still denied |
| ✅ `DELETE /containers/ai-sandbox` | still denied |
| ✅ `DELETE /volumes/important-data` | still denied |
| ✅ image / network / daemon endpoints | still denied |
| ❌ a **compromised harness** can still send a create with a `harness-ws-` name and an arbitrary HostConfig | the proxy cannot read the body |

So the trust boundary moved: the harness is now trusted with container-creation
power. Mitigations, in order of importance:

1. run it on a **disposable VPS** (docs/VPS.md) — a compromise costs a rebuild, not
   the laptop;
2. the HostConfig is built in `lib/docker.ts` from server-side values only — no
   request field ever reaches it (tested);
3. the image comes from `WORKSPACE_IMAGE` / `WORKSPACE_TEMPLATES`, never from the
   browser;
4. the registry (`/data/workspaces.json`) is the only set of names the API can
   address, so a request cannot touch a container the console did not create;
5. dedicated provider keys with hard spend limits.

If that trade is unacceptable, keep `WORKSPACE_IMAGE` unused and never register
the workspace routes — the rest of the console does not need them.

### 2.4 Residual risk after the overlay

The deny overlay is a hand-maintained list. It covers the Docker API paths that exist
today and is verified by a test, but a future Docker API addition could in principle
introduce a new destructive path under an allowed prefix.

Mitigation: `harness-web` remains the only proxy client, on a private network, and exposes
no generic Docker passthrough (G4). The overlay is the outer ring; G1–G4 are the inner ring.

**Accurate claim:** the browser cannot reach the Docker API at all; the harness container
can list/inspect/exec/start allowlisted containers but cannot create, remove, or
reconfigure containers. `ALLOW_START=1` is enabled to support auto-provision (starting a
stopped target container); `stop`/`restart`/`pause`/`kill` remain disabled.

## 3. Application-level guards (mandatory, not optional)

These are required precisely because the proxy cannot enforce them.

### G1 — Allowlist is the only source of container identity

```ts
// pseudo-contract
function resolveTarget(rawFromRequest: string): string {
  const allowed = env.TARGET_CONTAINERS.split(",").map(s => s.trim()).filter(Boolean);
  if (!allowed.includes(rawFromRequest)) throw new HttpError(403, "target not allowed");
  return rawFromRequest;
}
```

The URL segment is compared to the env allowlist **before** any `dockerode` call. Never
pass a request-derived string into `getContainer()`, `inspect()`, or `exec()` directly.

### G2 — Fixed command, allowlisted argv

The exec command is always constructed server-side from server configuration:

```ts
const argv = ["pi", "--mode", "rpc", "--session-id", "webchat"];  // CHAT_PI_ARGS
const argv = ["tee", agentDir + "/models.json"];                  // fixed, payload on stdin
const argv = ["ls", "-1ap", "--", workspaceDir];                   // fixed + validated path
```

No shell interpolation. Never `sh -c` with client input. Never accept an arbitrary `cmd`
from the WebSocket. (The one `sh -c` in the codebase is a constant script that prints
`$PI_CODING_AGENT_DIR`; nothing from a request is interpolated into it.)

### G3 — Path validation (workspace browse / uploads)

Paths from `GET /api/files/:target?path=` reach an argv slot. They must be **relative**,
and any `..` segment is rejected outright rather than resolved
(`server/src/lib/paths.ts`, asserted in `test/workspace.test.ts`). The absolute root comes
from the container's own `WORKDIR`/bind mount, never from the request. Uploaded filenames
are sanitised to `\p{L}\p{N}\p{M}` plus a few punctuation characters.

The same rule covers the `models.json` path: it is derived from the container's own
`$HOME`/`$PI_CODING_AGENT_DIR`, never from input.

### G4 — No generic Docker passthrough

There must be no `/api/docker/*` route, no "run arbitrary command" endpoint, and no
request field that becomes a Docker `HostConfig`, `Binds`, `Privileged`, or `CapAdd` value.

### G5 — `harness-web` must not receive the unix socket

Its only Docker access is `tcp://docker-proxy:2375` on a private network. If it also had
the socket, the proxy would be pointless.

## 4. Hardening checklist

| # | Control | Status |
|---|---|---|
| 1 | Proxy on private network, not published to host | Required |
| 2 | `harness-web` port 2001 bound to `127.0.0.1` only | Required |
| 3 | `harness-web` runs as non-root user | Required |
| 4 | Read-only root filesystem for `harness-web` where feasible | Recommended |
| 5 | `HARNESS_TOKEN` shared secret on WS + REST | Phase 1 optional, Phase 2 required if network-exposed |
| 6 | Log rejected target names (403) as a signal | Required |
| 7 | Pin proxy + node base images by digest | Recommended |
| 8 | No `privileged: true` anywhere | Required |
| 9 | **Deny overlay baked into the proxy image** (§2.3) | Required |
| 10 | Overlay regression test in CI (`proxy/test_overlay.py`) | Required |

Note item 3: the proxy's own docs require `--privileged` for the *proxy* container in
some SELinux/AppArmor contexts. Prefer running it without; if the operator's platform
requires it, scope that decision to the proxy container only and document it.

## 5. Threat model summary

| Actor | Can reach | Cannot reach |
|---|---|---|
| Browser (localhost) | `/api/targets`, WS attach for allowlisted containers | Docker API, arbitrary exec, other containers, container creation |
| `harness-web` (compromised) | Allowlisted containers' tmux + inspect | Container create/delete, host filesystem, other containers |
| `pi` inside target container | Its workspace mount | Host outside workspace, other containers, Docker daemon |
| `docker-proxy` | Host Docker socket | (nothing further — it *is* the boundary) |

## 6. Open item carried to Phase 2

If container creation is added later, the deny overlay must be relaxed for exactly the
create path — and the server must then validate the full create payload (`Binds`,
`Privileged`, `CapAdd`, `HostConfig`, image allowlist). Relaxing the overlay without
payload validation would let an attacker bind `/` into a new container. See
[docs/OPEN-QUESTIONS.md](docs/OPEN-QUESTIONS.md) §Q3.


---

## G6 — Credentials never enter a target container

The original rule for this project was "harness-web holds no AI credentials"
(SPEC §4.1). Supporting configurable providers required relaxing that, and the
relaxation is deliberately narrow:

- Real API keys exist **only** in the harness process and in
  `/data/providers.json` (`0600`, docker volume, gitignored).
- The browser can write keys but never read them back (`apiKeyPreview` only).
- A target container receives, in `~/.pi/agent/models.json`, a **placeholder
  token** and a `baseUrl` pointing at the harness proxy. The placeholder is
  useless anywhere else.
- No key is passed through `docker exec -e`, `--api-key`, or argv, so it cannot
  appear in `env`, `/proc`, `ps`, or a session JSONL — the four ways an agent
  inside the sandbox would otherwise see it.

Rationale: the agent in a sandbox has a bash tool and reads untrusted files, so
anything in its environment is treated as public. See
[AI-PROXY.md](AI-PROXY.md).

What this does NOT protect against:

- A compromised harness process (it must hold the key to proxy).
- An attacker who can write `providers.json` (then they own the keys anyway).
- A provider breach on the vendor's side.
