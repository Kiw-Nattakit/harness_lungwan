# KNOWLEDGE — documents the AI must learn and apply

The operator keeps standing instructions in the web console (**◫ → Knowledge**):
coding conventions, architectural rules, review checklists, project vocabulary.
The harness stores them, then publishes them into every allowlisted container as
**pi-native resources** — no new protocol, no prompt glue in the chat path.

## Two ways a document is applied

| Mode | Lands as | Behaviour |
|---|---|---|
| `on-demand` (default) | `<agent-dir>/skills/kb-<id>/SKILL.md` | pi advertises only the **name + description**; the model reads the body when the task matches |
| `always` | managed block in `<agent-dir>/APPEND_SYSTEM.md` | the text is merged into the **system prompt of every chat** |

`<agent-dir>` is the container's pi agent directory — `~/.pi/agent` unless
`PI_CODING_AGENT_DIR` says otherwise (resolved the same way as `models.json`).

Which one to pick:

- **on-demand** for anything long or situational (style guides, SQL rules,
  per-module conventions). Costs nothing in context until it is relevant, which
  is why it is the default.
- **always** for a handful of short, non-negotiable rules ("never force push",
  "all money values are integer satang"). Everything here is paid for on every
  turn, so keep it tight.

## What the operator sees

The description is the routing signal, so write both *what it does* and *when it
applies* — "Use when writing or reviewing SQL reports", not "SQL help". If it is
left blank the harness derives it from the first readable line of the body.

## Uploading a file

The **📎 อัปโหลด** button (or dragging files anywhere onto the dialog) turns a
file into a document:

| Kind | Behaviour |
|---|---|
| `.md` `.markdown` `.mdx` `.txt` `.rst` | imported as-is |
| code / config (`.ts` `.py` `.sql` `.yaml` `.json` `.sh` …) | imported as a reference document — useful for "follow this pattern" |
| PDF, DOCX, images, anything with NUL bytes | **rejected** (`415 NOT_TEXT`) — convert to Markdown first |

Limits: 4 MiB per request, and the resulting text must fit the 200,000-character
document limit. Uploading a file with the same name again **updates** the
document it created last time instead of piling up copies.

A Markdown file may carry its own configuration in frontmatter, so a rules file
is self-describing and can be moved between projects:

```markdown
---
title: Team coding rules
description: Use when writing or reviewing code in this repo
apply: on-demand        # or: always
require-read: true      # block write/edit/bash until this is read
tags: backend, typescript
---

## Rules
…
```

The frontmatter is stripped from the stored body; an explicit `id:` is honoured
when it is a valid slug.

## Read-before-acting (`require read`)

A system-prompt line is a request, not a control. For documents that genuinely
must be read before work starts, enable **บังคับอ่านก่อนลงมือทำ** on an
`on-demand` document. The harness then ships a second pi extension,
`<agentDir>/extensions/harness-knowledge-guard.js`, plus its requirement
manifest `<agentDir>/harness-knowledge-guard.json`:

```
agent asks to run write / edit / bash
        │
        ▼
tool_call hook ── every required skill read? ──yes──▶ runs
        │ no
        ▼
{ block: true, reason: "KNOWLEDGE REQUIRED — read: <paths>" }
```

- Tools blocked while anything is unread: `bash`, `write`, `edit`, `powershell`.
  `read`, `grep`, `find`, `ls` are never blocked, so the agent can always go and
  read the documents.
- A requirement is satisfied when the file is read with the `read` tool **or**
  the path appears in a `cat`-style bash command — what matters is that the text
  reached the model.
- Before each user turn the guard injects a reminder listing the unread files
  (hidden from the transcript display).
- After a compaction the requirement is re-armed, because the earlier read may
  no longer be in context.
- Entries whose file has disappeared are ignored, so a stale manifest can never
  brick a session.

`always` documents cannot use this flag: they are already part of the system
prompt on every turn.

**Risk to know about:** while a required document is unread, the agent cannot
run *any* bash command. If the model refuses to read, the pane looks stuck — the
block reason names the files, and disabling the switch (or the doc) frees it.
Set `KNOWLEDGE_GUARD=0` in the harness environment to stop installing the guard.
If the agent directory is not the default one, the extension can read its
manifest from an explicit path with `HARNESS_KNOWLEDGE_GUARD_FILE=/abs/path.json`.

## Sync lifecycle

| Trigger | Effect |
|---|---|
| `PUT` / `DELETE /api/knowledge` | documents are stored, then republished to every allowlisted container; running chat processes are restarted |
| `POST /api/provision` (UI: **Start all**) | models.json **and** the knowledge base are republished |
| Harness boot with `AUTO_PROVISION=1` | same republish, fire-and-forget |
| `POST /api/knowledge/sync` (UI: **Sync**) | republish without editing — e.g. a container was down during a save |

Each sync also rewrites `<agentDir>/harness-knowledge-guard.json` (absolute paths
for this container) and the guard extension, so the read-before-acting set always
matches the enabled documents.

pi reads skills and `APPEND_SYSTEM.md` **only at startup**, which is why a write
restarts the chat process. The conversation itself is not lost: the chat uses the
persistent session `--session-id webchat`, and the fresh process replays history
through `get_messages` (see [CHAT.md](CHAT.md)).

With `AUTO_PROVISION=0` nothing is published at boot; press **Sync** (or
**Start all**) after the container is up.

## Never clobbering the operator's own setup

Both targets are shared with the operator, so the sync is deliberately narrow:

- **Skills** — only directories named `skills/kb-<id>` are ever written or
  deleted, and only those listed in the harness manifest
  `<agent-dir>/.harness-knowledge.json`. Every other skill in that directory is
  untouched.
- **APPEND_SYSTEM.md** — only the region between
  `<!-- harness-lungwan:knowledge:begin -->` and
  `<!-- harness-lungwan:knowledge:end -->` is rewritten. Any text the operator
  wrote above or below the markers is preserved. Removing the last `always`
  document removes the region and leaves the rest of the file byte-identical.
- A truncated region (begin marker without an end marker) is replaced up to EOF
  rather than appended, so a half-written file cannot duplicate the block.
- The guard owns exactly two paths: `<agentDir>/harness-knowledge-guard.json`
  (rewritten each sync) and `<agentDir>/extensions/harness-knowledge-guard.js`
  (installed each sync). Nothing else in `extensions/` is touched.

`skills` can also be turned off for a container with pi's `--no-skills`; the
harness never passes that flag, but if the operator adds it to `CHAT_PI_ARGS`
knowledge will stop being advertised.

## Storage

One JSON file, mode `0600`, outside the repo:

```ini
KNOWLEDGE_FILE=/data/knowledge.json   # default; on the harness-data volume
```

If the path is not writable the console still works in memory, shows a red
banner, and the server logs `CANNOT PERSIST knowledge base …` — the same failure
mode as the provider store. `/data` is the `harness-data` volume in
`compose.yaml`; the container filesystem is read-only, so no volume means no
persistence.

## Limits

| Limit | Value | Why |
|---|---|---|
| documents | 64 | keeps a sync and the UI list manageable |
| body | 200,000 chars | a skill is read by the model, not a document store |
| upload | 4 MiB per request | protects the server from a huge body |
| title | 120 chars, one line | becomes the skill heading |
| description | 500 chars, one line | pi caps skill descriptions at 1024 and routes on them |
| id | `^[a-z0-9][a-z0-9-]{0,47}$` | it is a directory name (`kb-<id>`) inside the container |
| tags | 8, each `[\p{L}\p{N}_.+#-]{1,32}` | UI grouping only; not sent to the model |

A non-Latin title (e.g. Thai) cannot produce an ASCII slug, so the generated id
falls back to `doc`, `doc-2`, … — set the id explicitly if that matters.

## Security notes

- No credential ever goes to a container through this path; keys stay in the
  provider store ([AI-PROXY.md](AI-PROXY.md)).
- Knowledge text **becomes model instructions**. Pasting untrusted text (a chat
  log, a scraped page) gives that text influence over the agent. Treat the
  editor as a place for your own rules.
- The full body is returned to the browser by `GET /api/knowledge` — it is the
  operator's own text, not a secret, and the console is loopback-only
  ([SECURITY.md](SECURITY.md)).
- Files are written with a constant argv (`tee <path>`) where the path is derived
  from a validated slug under the container's own agent directory — never from
  request input (SECURITY G2).

## Troubleshooting

| Symptom | Check |
|---|---|
| AI ignores a document | Is it enabled? Is the mode right — `always` for "every answer", `on-demand` for "when relevant"? |
| Just edited, no effect | The chat process restarts on save; reconnect if a pane shows a closed socket |
| Upload rejected with 415 | The file is not UTF-8 text (PDF/DOCX/image) — convert it to Markdown first |
| Agent keeps getting blocked | A `require read` document is unread. The block reason lists the paths; disable the switch if it is not wanted |
| Nothing inside the container | Container was down during the save → press **Sync**; check `published` errors in the editor |
| Whole block vanished from APPEND_SYSTEM.md | That is expected when the last `always` document is deleted or disabled |
| Wrong agent directory | `docker exec <c> sh -c 'echo ${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}'` in the target |

## API

See [API.md](API.md) § `/api/knowledge`.
