# WORKSPACES — create project containers from the console

The **＋** button creates a container for a new project instead of asking you to
write a compose file by hand. It is the only place the harness asks Docker to
create anything, and the boundary is enforced in the proxy, not by trust.

```
web console ──POST /api/workspaces──▶ harness  (builds HostConfig)
                                        │  POST /containers/create?name=harness-ws-<name>
                                        ▼
                                  docker-proxy  (allow ONLY harness-ws-*)
                                        ▼
                                  host dockerd  → harness-ws-<name>
                                                   └ /workspace (own volume)
```

## What a workspace is

| | |
|---|---|
| container | `harness-ws-<name>` (the prefix is the security boundary) |
| image | from a server-side template (`WORKSPACE_IMAGE` / `WORKSPACE_TEMPLATES`) |
| data | its own named volume `harness-ws-<name>-data` mounted at `/workspace` |
| network | `harness-net` (so `pi` inside can reach the AI proxy by name) |
| limits | `Memory`/`MemorySwap`, `NanoCpus`, `PidsLimit` from the template |
| hardening | `CapDrop: ALL`, `no-new-privileges`, never privileged |
| chat | it becomes a target immediately (models/knowledge/policy are synced) |

## Templates (answering "do I need a new image?")

A template is just *image + resource limits*. You do **not** need to build
anything new: use the image you already run today (it already has `pi` + git).

```ini
WORKSPACE_IMAGE=ai-sandbox:latest
```

Add more later without touching code:

```ini
WORKSPACE_TEMPLATES=[{"id":"node","label":"Node dev","image":"ai-sandbox:latest","cpus":2,"memoryMb":4096},{"id":"heavy","label":"Heavy (builds)","image":"ai-sandbox:latest","cpus":4,"memoryMb":8192}]
```

Limits are clamped (0.5–16 CPU, 512–32768 MB, 128–8192 pids); a malformed JSON
falls back to the default template instead of leaving you unable to create one.

## API

See [API.md](API.md) § `/api/workspaces` — `GET`, `POST`, `DELETE ?purge=1`,
`POST /:name/start|stop`.

## Security boundary

The proxy allows exactly four things, all scoped to the `harness-ws-` namespace
(and injected *before* the global method gate, because `DELETE` would otherwise
be refused there):

| Request | Allowed? |
|---|---|
| `POST /containers/create?name=harness-ws-demo` | yes |
| `POST /containers/create?name=anything-else` | **no** |
| `POST /containers/harness-ws-demo/start|stop` | yes |
| `POST /containers/ai-sandbox/stop` | no |
| `DELETE /containers/harness-ws-demo` | yes |
| `DELETE /containers/ai-sandbox` | **no** |
| `DELETE /volumes/harness-ws-demo-data` | yes |
| `DELETE /volumes/anything-else` | **no** |

`python3 proxy/test_overlay.py` asserts this table (16 deny + 14 allow).

**The honest limit:** the proxy cannot read the request body, so a compromised
harness could still create a privileged container with a `harness-ws-` name. That
is why this belongs on a disposable VPS ([VPS.md](VPS.md)) and why the HostConfig
is built server-side from template values only. Full reasoning:
[SECURITY.md](SECURITY.md) §2.5.

## Operating

- **Create**: ＋ → name (`demo`) → template → สร้าง. The chat is usable at once.
- **Stop/start**: per-row buttons. Files survive (the container is not recreated).
- **ลบ**: removes the container, keeps `harness-ws-demo-data`.
- **ลบ+ข้อมูล**: also removes the volume — irreversible.
- Deleting the container of an *open* chat closes that chat process first.
- Workspaces are persisted in `/data/workspaces.json`; the allowlist is
  `TARGET_CONTAINERS` ∪ that registry, so they survive a harness restart.

## Limits and gotchas

- max **32** workspaces; name ≤ 30 chars of `a-z 0-9 -`.
- The image must contain `pi` (the chat needs it) and `git` (git panel + guard).
- Files written outside `/workspace` (e.g. `/root`, global npm installs) live in
  the container layer: they survive stop/start but **not** ลบ+สร้างใหม่.
- A workspace gets no published port. To look at a dev server inside it you need a
  tunnel (docs/VPS.md) — the in-console preview is the next phase.
