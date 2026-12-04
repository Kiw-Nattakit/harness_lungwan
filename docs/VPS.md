# VPS — running the harness on a server you reach from your laptop

The laptop runs no AI and holds no keys: it is only a browser. Everything
(harness, target containers, the agent's jail) lives on the VPS, which is treated
as **disposable** — if it gets broken, you rebuild it.

```
laptop                     VPS
┌────────────┐   ssh -L   ┌──────────────────────────────────────────────┐
│ browser    │───────────▶│ 127.0.0.1:2001  harness-web                  │
│ :2001      │  tunnel    │        │ docker-proxy (no port)              │
└────────────┘            │        ▼                                     │
                          │  host dockerd                                │
                          │   ├── ai-dind  ← the AI's jail (own dockerd) │
                          │   └── …other allowlisted containers          │
                          └──────────────────────────────────────────────┘
```

Nothing is published to the internet. The console has **no authentication**, so
the tunnel is not a convenience — it is the security boundary.

---

## 1. Sizing

| Workload | vCPU | RAM | Disk |
|---|---|---|---|
| harness + chat + git, no jail | 2 | 4 GB | 40 GB |
| harness + **ai-dind** (builds, compose stacks) | **4** | **8 GB** | **80 GB NVMe** |
| heavy image builds / multiple services | 8 | 16 GB | 160 GB |

Disk is what runs out first (`/var/lib/docker` inside the jail + build cache).
Choose a provider with a snapshot/backup feature.

---

## 2. Install

```bash
# host prep (Debian/Ubuntu)
adduser --disabled-password --gecos "" deploy
usermod -aG sudo deploy
apt-get update && apt-get install -y docker.io docker-compose-v2 git ufw fail2ban
ufw default deny incoming
ufw allow 22/tcp
ufw enable

# code + config
sudo -iu deploy
git clone <your-repo> /srv/harness && cd /srv/harness
cp .env.example .env
#   TARGET_CONTAINERS=ai-dind        (with the sandbox, docs/SANDBOX.md)
#   USAGE_TZ=Asia/Bangkok
#   AUTO_PROVISION=1

# main stack (VPS override adds log rotation + resource ceilings)
docker compose -f compose.yaml -f compose.vps.yaml up -d --build
docker compose -f compose.yaml -f compose.vps.yaml ps
curl -s localhost:2001/api/health

# optional: the AI's jail
docker compose -f compose.sandbox.yaml up -d
docker compose -f compose.sandbox.yaml ps      # ai-dind healthy
```

Then set `TARGET_CONTAINERS=ai-dind`, `docker compose -f compose.yaml -f compose.vps.yaml up -d`
(recreate applies the new env), open the tunnel, press **Start all**.

> Always pass **both** files. `docker compose up -d` alone would drop the VPS
> ceilings and use the base port mapping.

---

## 3. Access — pick one

### 3.1 SSH tunnel (recommended)

```bash
ssh -N -L 2001:127.0.0.1:2001 deploy@203.0.113.10
# then open http://localhost:2001
```

`~/.ssh/config`:

```
Host harness
  HostName 203.0.113.10
  User deploy
  LocalForward 2001 127.0.0.1:2001
  ServerAliveInterval 30
  ServerAliveCountMax 3
  ExitOnForwardFailure yes
```

Keep it alive without a terminal (`autossh`):

```bash
# ~/.config/systemd/user/harness-tunnel.service
[Unit]
Description=Harness SSH tunnel
After=network-online.target

[Service]
ExecStart=/usr/bin/autossh -M 0 -N harness
Restart=always
RestartSec=5

[Install]
WantedBy=default.target
```

```bash
systemctl --user enable --now harness-tunnel
loginctl enable-linger "$USER"   # keep it running after logout
```

What the tunnel gives you for free: encryption, authentication, no exposed port,
no TLS certificate, and WebSocket works unchanged (it is one TCP connection).

### 3.2 Tailscale (phone / several machines)

```bash
curl -fsSL https://tailscale.com/install.sh | sh && sudo tailscale up
```

Two options:

- **serve** (best): `tailscale serve --bg 2001` → `https://<machine>.<tailnet>.ts.net`
  with a real certificate, and the port stays on loopback.
- **bind to the tailscale IP**: publish `100.x.y.z:2001:2001` instead of
  127.0.0.1 — acceptable inside a tailnet, but `serve` is tidier.

### 3.3 Public URL (needs a token)

If you really need a public hostname, put a TLS reverse proxy in front **and** set
`HARNESS_TOKEN` (see [AUTH.md](AUTH.md)):

```bash
openssl rand -base64 32          # → .env HARNESS_TOKEN=…
docker compose -f compose.yaml -f compose.vps.yaml up -d
```

Caddy one-liner: `console.example.com { reverse_proxy 127.0.0.1:2001 }`.
The console stays bound to `127.0.0.1`; without a token, anyone who finds the URL
can run the agent.

### 3.4 Public internet without a token — don't

The console can start chats on your keys, exec into containers, read your code
and approve git writes. With no auth, "public" means "anyone". If you truly need
it, first add an application-level token and a TLS reverse proxy; until then,
use 3.1 or 3.2.

### Firewall gotcha

Docker inserts its own iptables rules ahead of ufw's INPUT chain, so
`ufw deny 2001` does **not** block a container published on `0.0.0.0`. The
control that actually works is the bind address: keep `127.0.0.1:2001:2001`
(`compose.vps.yaml` does this). For anything else, filter in the `DOCKER-USER`
chain.

---

## 4. The AI's jail (optional but recommended on a VPS)

Because the VPS is disposable, `privileged: true` DinD is the pragmatic choice:
the agent gets a real Docker daemon of its own, and an escape would compromise
the VPS — not your laptop.

```bash
docker compose -f compose.sandbox.yaml up -d
docker compose -f compose.sandbox.yaml logs -f ai-dind   # wait for dockerd
```

Verify the boundary (see docs/SANDBOX.md § Verify):

```bash
docker exec ai-dind docker run --rm -v /:/host alpine ls /host   # jail rootfs, not the host's
docker exec ai-dind docker ps                                     # the inner daemon
docker ps                                                         # only `ai-dind` on the host
```

---

## 5. Data: what must survive a rebuild

| Path | Contains | Backup |
|---|---|---|
| `/data` (volume `harness-lungwan_harness-data`) | provider keys, knowledge, policy, usage log, prices, budget | see below |
| `sandbox-work` volume | the code the AI works on | push to a git remote |
| `sandbox-docker` volume | inner images/layers | **not** worth backing up — rebuild |
| `.env` | allowlist, timezone, overrides | keep in a password manager |

```bash
# backup /data to the VPS filesystem, then copy it to your laptop
docker run --rm -v harness-lungwan_harness-data:/data:ro -v /srv/harness:/backup alpine \
  tar czf /backup/data-$(date +%F).tgz -C /data .
scp deploy@203.0.113.10:/srv/harness/data-*.tgz ./backups/
```

Snapshot the whole VPS before anything risky (first DinD experiment, a big
upgrade). `docker compose down` does not delete named volumes; `down -v` does —
never run that unless you mean it.

---

## 6. Spend control

- Use a **dedicated API key** for this VPS and set a hard spend limit on it in
  the provider's console. This is the strongest single control: even a
  compromised harness cannot exceed the cap.
- Set `USAGE_BUDGET_*` in the report (**▤** → งบการใช้จ่าย): warn at 80 %, red at
  100 %.
- Watch the first day's usage numbers before leaving it unattended.

---

## 7. Updating

```bash
cd /srv/harness
git pull
docker compose -f compose.yaml -f compose.vps.yaml up -d --build
docker compose -f compose.sandbox.yaml up -d --build   # only if sandbox/ changed
```

Then press **Start all** once (republishes models.json, knowledge, policy).
`docker compose restart` is not enough — it keeps the old image. Full checklist:
[UPGRADE.md](UPGRADE.md).

---

## 8. Checklist

- [ ] `ufw` deny incoming, allow 22 only; no other port published on `0.0.0.0`
- [ ] Access through SSH tunnel or tailnet, never public
- [ ] Dedicated provider key with a spend limit
- [ ] `USAGE_TZ` + daily/monthly budget set
- [ ] `/data` backup copied off the VPS (and a restore rehearsed once)
- [ ] Snapshot taken before enabling the privileged sandbox
- [ ] The VPS holds **no** personal files, no other repos, no other SSH keys
- [ ] `docker compose -f compose.yaml -f compose.vps.yaml config` shows
      `127.0.0.1:2001:2001` (not `0.0.0.0`)

---

## 9. Troubleshooting

| Symptom | Cause / fix |
|---|---|
| `localhost:2001` refused while the tunnel is open | the port is bound to `127.0.0.1` **on the VPS** (correct) — the tunnel must forward to `127.0.0.1:2001`, not to the VPS public IP |
| Tunnel drops on laptop sleep | `ServerAliveInterval` + autossh unit (§3.1) |
| UI loads but chat never connects | WebSocket blocked by a corporate proxy — the tunnel carries it as plain TCP, so test `ssh` from that network first |
| `ai-dind` unhealthy | dockerd still starting; check `logs ai-dind`; nested storage may have fallen back (docs/SANDBOX.md § Storage) |
| Everything is slow after a while | disk full — `df -h`, then prune the inner daemon: `docker exec ai-dind docker system prune -af` |
| Provider rejects requests from the VPS | some free tiers block datacenter IPs; use a paid key or a residential exit |
| "today" resets at 07:00 | `USAGE_TZ` is UTC-based; set `Asia/Bangkok` |
| Container out of memory | raise `mem_limit` in `compose.vps.yaml` / `compose.sandbox.yaml` |
