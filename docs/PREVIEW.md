# PREVIEW — look at a dev server running inside a container

The AI writes code in a workspace; you want to *see* the result without opening
another port, another tunnel, or another DNS record. The console proxies the
container's port for you.

```
browser ──▶ harness-web :2001 ──fetch/pipe──▶ <container IP>:<port>
              (Host or /preview/ routing)        (e.g. harness-ws-demo:3000)
```

Nothing is published: the harness resolves the container's **own IP on a Docker
network** and proxies to it. `PREVIEW=0` disables the feature completely.

## Two ways to address the same server

### Host mode — best fidelity (default)

```
http://<container>-<port>.localhost:2001/
http://harness-ws-demo-3000.localhost:2001/
```

- Every modern browser resolves `*.localhost` to loopback, so this works with an
  SSH tunnel unchanged (the `Host` header travels through the tunnel).
- **No rewriting**: absolute paths, cookies, redirects and HMR websockets behave
  exactly as the app expects.
- Requires plain `http` for the console (an `https` console + `http` preview =
  mixed content, blocked by the browser).
- Optional: point `PREVIEW_DOMAIN` at a wildcard domain
  (`*.preview.example.com`) when you front the console with a reverse proxy.

### Path mode — works everywhere

```
http://<console>/preview/<container>/<port>/
http://myserver.tail1234.ts.net/preview/harness-ws-demo/3000/
```

- Works through Tailscale, a public reverse proxy, anything that can reach the
  console.
- The harness rewrites HTML (`<base>` + absolute `src/href/action`) and
  `Location` headers. WebSocket upgrades are **not** proxied in this mode, so
  HMR may fall back or fail.

## Requirements on the app

| Requirement | Why |
|---|---|
| Bind `0.0.0.0`, not `127.0.0.1` | the harness connects from another container |
| Listen on a known port | the port is part of the URL |
| Plain http | the proxy does not terminate TLS for the app |

In practice: `npm run dev -- --host 0.0.0.0 --port 3000`, `vite preview --host 0.0.0.0`,
`python -m http.server 8000 --bind 0.0.0.0`, and so on.

## Using it

**＋ Workspaces → Preview**: pick a workspace, type the port, then
**เปิด (Host)** or **เปิด (Path)**. The console builds the URL for you.

The target can be any allowlisted container — a workspace the console created, a
container from `TARGET_CONTAINERS`, or the `ai-dind` jail (for an app the AI runs
**in the jail itself**; containers the AI creates *inside* the inner daemon are
not reachable unless they publish a port on the jail).

## Security

| Control | Behaviour |
|---|---|
| Target | must be in the allowlist (env ∪ managed workspaces) — otherwise `403` |
| Upstream | always the container's own Docker-network IP; the URL never becomes a host |
| Port | integer 1–65535, no protocol, no path traversal |
| Scope | the proxy speaks only http and only to that container |
| Disable | `PREVIEW=0` → both modes return 404 |
| Access | inherits the console's own boundary (SSH tunnel / tailnet); it adds no new auth |

Because the upstream address is derived from Docker, this cannot be used as a
generic SSRF proxy (it cannot reach `docker-proxy`, the internet, or the host).

## Limits

- Path mode does **not** rewrite CSS `url(/…)`, JSON bodies, or URLs that
  JavaScript builds at runtime — those apps need Host mode.
- Path mode does not proxy websockets (HMR, live reload, colyseus/socket.io).
- A single upstream `Host` is used per request; apps that check `Host` allowlists
  may reject the preview origin.
- Server-Sent Events and streaming responses work (the body is streamed through).
- Large HTML (> 8 MB) is passed through **unrewritten** in path mode (it still
  loads if the app only uses relative URLs).

## Troubleshooting

| Symptom | Cause / fix |
|---|---|
| `502 PREVIEW_FAILED … is not running` | start the workspace, or the wrong container name |
| `502` with `ECONNREFUSED`/`EHOSTUNREACH` | nothing listens on that port, or it binds `127.0.0.1` inside the container |
| Host mode: browser cannot resolve the name | use `http`, and check the suffix (`PREVIEW_DOMAIN`); `*.localhost` needs a modern browser |
| Blank page / 404 on assets (path mode) | app uses absolute paths — switch to Host mode |
| HMR loops (path mode) | expected: websockets are not proxied there |
| `403 TARGET_NOT_ALLOWED` | add the container to `TARGET_CONTAINERS`, or create it as a workspace |
| HTTPS console, Host mode blocked | use Path mode, or put the preview behind the same TLS proxy with a wildcard domain |
