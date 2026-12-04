# UPGRADE — updating the running containers

How to ship a new harness build without losing provider keys, knowledge or usage
history: **rebuild `harness-web`, recreate it, then republish once.**

Nothing inside the target containers has to be rebuilt. `ai-sandbox` (or whatever
`TARGET_CONTAINERS` lists) keeps running; the harness only writes files into it at
runtime through `docker exec`.

## TL;DR

```bash
git pull                      # or: bring your committed changes over
docker compose up -d --build  # rebuilds harness-web, replaces the container
docker compose ps             # both services "running"
curl -s localhost:2001/api/health
```

On a **VPS**, keep passing the override (otherwise the resource ceilings and the
loopback port contract are dropped):

```bash
docker compose -f compose.yaml -f compose.vps.yaml up -d --build
docker compose -f compose.sandbox.yaml up -d --build   # only if the jail is used
```

Then in the UI press **Start all** once. That republishes `models.json` (now with
prices) and the knowledge base into every target, and restarts the chat process so
pi picks them up.

## What a rebuild does and does not touch

| Thing | Effect of `up -d --build` |
|---|---|
| `/data` (named volume) | **untouched** — provider keys, knowledge, usage log, prices, budget |
| Target containers | **untouched** — not restarted, not rebuilt, not re-mounted |
| `docker-proxy` | rebuilt when `proxy/` changed — **this release adds `proxy/allow-workspaces.cfg` and a two-pass injection, so `--build` is required**; existing grants are unchanged |
| `ai-dind` (sandbox) | separate compose project — update it explicitly: `docker compose -f compose.sandbox.yaml up -d --build`; the `sandbox-docker` volume keeps the agent's images |
| Running chats | the pi process inside the target is restarted on the next attach (history is kept: `--session-id webchat`) |
| Images | `harness-web` is rebuilt from `Dockerfile`; no new npm dependencies were added |

`docker compose restart` is **not** enough: it keeps the old image and the old
environment. Use `up -d --build` (compose recreates the container when the image or
the environment changes).

`.dockerignore` now excludes `node_modules/`, `web/dist/`, `.git/` and `docs/`, so
the build context is a few MB instead of ~110 MB and the image always installs its
own Linux dependencies instead of inheriting the host's `node_modules`.

## Settings: what must be added

Nothing is required — every new variable has a default in `compose.yaml`. They only
matter if you want different values:

| Variable | Default | Set it when |
|---|---|---|
| `USAGE_TZ` | `Asia/Bangkok` | your day boundary differs |
| `USAGE_RETENTION_DAYS` | `180` | you want a shorter/longer history |
| `USAGE_MAX_BYTES` | `52428800` (50 MB) | the log must stay smaller |
| `AI_STREAM_USAGE` | `1` | only if *every* provider rejects `stream_options` (per-provider switch is better) |
| `PRICING_SOURCE` | OpenRouter `/api/v1/models` | you mirror the catalogue internally |
| `PRICING_TTL_MS` | `86400000` | price refresh cadence |
| `BALANCE_TTL_MS` | `900000` | balance check cadence |
| `PI_MODELS_COST` | `1` | set `0` if an **older pi** inside the containers cannot parse `cost` in `models.json` |
| `KNOWLEDGE_GUARD` | `1` | set `0` to publish knowledge without the read-first guard |
| `WORKSPACE_IMAGE` | `ai-sandbox:latest` | image used when creating a workspace from the console |
| `WORKSPACES_FILE` | `/data/workspaces.json` | registry of created workspaces |
| `HARNESS_TOKEN` | *(empty)* | set only for a public URL; empty = no auth |
| `HARNESS_SESSION_TTL_MS` | `604800000` | session lifetime (7 days) |
| `PREVIEW` | `1` | `0` disables the preview proxy entirely |
| `PREVIEW_DOMAIN` | `localhost` | suffix for Host-mode preview URLs (or a wildcard domain) |

Set them in `.env` next to `TARGET_CONTAINERS`, then `up -d --build` again (a
`restart` would not apply them).

Two runtime facts the new features rely on:

- **Outbound HTTPS from `harness-web`** to `openrouter.ai` (prices) and
  `api.deepseek.com` (balance). The bridge network allows it by default; if your
  egress is filtered, everything still works — you just get no prices/balance.
  Nothing else needs a network change.
- **Egress from target containers** to `http://harness-web:2001` is unchanged
  (that is the existing AI proxy path).

## Checklist after the update

1. `curl -s localhost:2001/api/health` → `"docker":{"reachable":true}`.
2. **Start all** → the sidebar cards come up; the log prints
   `models.json <target>: … provider(s)` and
   `knowledge <target>: … skill(s), … always-on, … read-first`.
3. Open a chat, send one message, then open **▤ Usage**: `requests` and `tokens`
   must be non-zero within a few seconds. If tokens are 0, the provider returned
   no `usage` — check the per-provider *"ขอ token usage ตอน stream"* switch.
4. **↻ ราคา** in the Usage page → `models` > 0 and the footnote shows the
   OpenRouter host. `USD` values appear for priced models.
5. **OpenRouter/DeepSeek** providers: the balance row shows a number, or an
   explicit error (`upstream 401` = key rejected).
6. **◫ Knowledge**: add or open a document → the editor's `published` line shows
   the agent directory per target; `Sync` succeeds.
7. **⚖ Policy**: add one rule → the dialog says whether it restarted (first rule
   does, one-time); send a message and check the agent follows it. Then edit the
   rule again — this time it must apply **without** a restart.
8. Inside a target, optional spot-check:
   ```bash
   docker exec ai-sandbox ls ~/.pi/agent/skills            # kb-<id> dirs
   docker exec ai-sandbox tail -20 ~/.pi/agent/APPEND_SYSTEM.md
   docker exec ai-sandbox cat ~/.pi/agent/harness-knowledge-guard.json
   docker exec ai-sandbox cat ~/.pi/agent/harness-policy.md
   ```

## Files now kept in `/data`

```
/data/providers.json      AI keys + placeholder tokens   (0600, the secret)
/data/knowledge.json      documents
/data/usage.jsonl         one line per model call (~250 B each; pruned at boot)
/data/pricing.json        cached OpenRouter catalogue
/data/usage-budget.json   daily/monthly USD ceilings
/data/policy.json         live policy rules (injected every turn)
```

Backup (host):

```bash
docker run --rm \
  -v harness-lungwan_harness-data:/data:ro \
  -v "$PWD":/backup alpine \
  tar czf /backup/harness-data-$(date +%F).tgz -C /data .
```

Restore is the same command with `xzf` — stop the stack first.

Check ownership if a new file reports "not writable" in the UI:

```bash
docker compose exec harness-web ls -ln /data      # owner must be 1001
docker compose exec -u 0 harness-web chown -R 1001:1001 /data
```

(The image creates `/data` owned by 1001 so a *fresh* volume is correct; an old
volume created before that fix can be root-owned.)

## Rollback

```bash
git log --oneline -5
git checkout <previous-sha>
docker compose up -d --build
```

`/data` is not touched. The extra files (`usage.jsonl`, `pricing.json`,
`usage-budget.json`, `knowledge.json`) are simply ignored by the older build; delete
them only if you want the disk space.

## Why no target-container rebuild

Everything the harness adds to a target is a file written at runtime:

| Path inside the target | Written by |
|---|---|
| `<agent-dir>/models.json` | provider publish |
| `<agent-dir>/skills/kb-*/SKILL.md` | knowledge sync |
| `<agent-dir>/APPEND_SYSTEM.md` (managed block) | knowledge sync |
| `<agent-dir>/harness-policy.md` | policy save (read every turn) |
| `<agent-dir>/extensions/harness-*.js` | provider publish / knowledge / policy sync |
| `<agent-dir>/.harness-knowledge.json`, `harness-knowledge-guard.json` | knowledge sync |

`pi` reads all of these at start-up, which is why saving config restarts the chat
process instead of asking for a new image.

## Troubleshooting

| Symptom | Cause / fix |
|---|---|
| `docker compose ps` shows the old image | `--build` was missing, or compose reused the container — `docker compose up -d --force-recreate --build` |
| New env var has no effect | the container was restarted, not recreated: run `up -d` again |
| Usage page empty after chats | calls must go through `/api/ai/…`; check `USAGE_FILE` is writable |
| Prices 0 models | no egress to `openrouter.ai` — set `PRICING_SOURCE` to a reachable mirror |
| Chat fails right after the update with a models.json error | the in-container pi is too old for `cost` → set `PI_MODELS_COST=0`, `up -d --build`, **Start all** |
| Knowledge not applied | container was down during the save → press **Sync** in ◫ |
| Usage/balance lost after restart | `/data` is not the volume (`docker compose config` shows the mount) |
