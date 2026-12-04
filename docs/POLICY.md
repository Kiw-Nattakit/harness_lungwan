# POLICY — rules that apply to the AI *while it runs*

The console has a second place for "instructions", separate from Knowledge:

| | **Policy** (this page) | **Knowledge** ([KNOWLEDGE.md](KNOWLEDGE.md)) |
|---|---|---|
| Shape | short rules, always active | documents the AI may or must read |
| Reaches the model | injected into the system prompt **every turn** | `always` → at start-up; `on-demand` → as a skill when relevant |
| Edit takes effect | **next message, no restart** | on save (the chat process is restarted; history kept) |
| Cost | paid on every request → keep it short | `always` also paid every request; `on-demand` only when read |
| Use for | "ห้ามลบไฟล์โดยไม่ถาม", "ตอบเป็นภาษาไทย", "ต้องรัน test ก่อน commit" | style guides, architecture notes, long checklists |

Both can be used at the same time. Policy wins over the model's own defaults; a
Knowledge document is what the model consults for the *task*.

## How "live" works

```
web console  ──save──▶  /data/policy.json
                            │ sync
                            ▼
     <agent-dir>/harness-policy.md          ← rewritten on every save
     <agent-dir>/extensions/harness-policy.js  ← installed once
                            │
              pi, already running in the container
                            │  before_agent_start (every turn)
                            ▼
                 reads the file (mtime-cached) →
                 sets systemPromptOptions.sections.operator_policy
```

The extension re-reads the markdown before each run, so an edit is visible to the
**currently running** `pi` on its next message — no reconnect, no lost context.

The injection point is a prompt *section*, which pi diffs against what the model
already received: an unchanged policy costs nothing extra, and an edited one costs
exactly one prompt-cache miss. (On a pi build without `systemPromptOptions` the
extension falls back to appending a `<operator_policy>` block to the prompt.)

## When a restart does happen

Only the extension itself needs a process start. So:

| Change | Restart? |
|---|---|
| edit the text of an existing rule | **no** — next turn applies it |
| enable/disable a rule while others stay active | no |
| **first** rule enabled (none → some) | yes, once — the extension must be loaded |
| **last** rule removed or disabled (some → none) | yes, once — so the old policy stops being injected |

The save dialog says which case happened. A restart is the normal chat restart:
the conversation is preserved (`--session-id webchat`) and the pane reconnects.

## Files

```ini
POLICY_FILE=/data/policy.json          # 0600, on the harness-data volume
```

Inside each target container:

| Path | Written by | Read when |
|---|---|---|
| `<agent-dir>/harness-policy.md` | every policy save | every turn |
| `<agent-dir>/extensions/harness-policy.js` | every policy save | at pi start-up |

`HARNESS_POLICY_FILE` (container env) can point the extension at another file if
the agent directory is non-standard — only useful for unusual setups.

## Writing good rules

- **Imperative and testable**: "ก่อน commit ให้รัน `npm test`" beats "ควรระวังเรื่องคุณภาพ".
- **Short.** Every rule is in every request. The editor shows the character count;
  a few hundred characters per rule is plenty.
- **One topic per rule** so it can be disabled independently.
- **Do not duplicate Knowledge.** If it is a long document the model should read
  when needed, put it in Knowledge (`on-demand`); if it must be *applied*, it is a
  policy.
- Rules can also trigger the git guard / read-first guard — they are independent
  controls, not replacements.

## Limits

| Limit | Value | Why |
|---|---|---|
| rules | 32 | the whole set is injected on every request |
| body | 20,000 chars per rule | same reason |
| title | 120 chars, one line | becomes the markdown heading |
| id | `^[a-z0-9][a-z0-9-]{0,47}$` | stable key for upsert/delete |

## Security notes

- No credential is involved; the store is 0600 on the volume and the text is
  returned to the browser (loopback-only console).
- Policy text **becomes instructions to the model**. Only paste text you trust: a
  scraped page or an untrusted log can carry prompt injection.
- Written with a constant argv (`tee <path>`) where the path is derived from the
  container's own agent directory — never from request input (SECURITY G2).

## Troubleshooting

| Symptom | Check |
|---|---|
| Rule edited but the AI ignores it | Is the rule **enabled**? Was the very first rule enabled — did that save restart the chat? |
| Nothing inside the container | Container was down during the save → press **Sync**; check the per-target error in the editor |
| Rule still applied after deleting | Deleting the last rule needs the restart to unload the extension; the dialog says when it happened |
| Want to verify the text | `docker exec <c> cat ~/.pi/agent/harness-policy.md` |
| Extension not loaded | `docker exec <c> ls ~/.pi/agent/extensions/` must list `harness-policy.js`; press **Sync**, then reopen the chat |

## API

See [API.md](API.md) § `/api/policy`.
