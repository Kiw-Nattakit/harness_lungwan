# CHAT — native web chat over `pi --mode rpc`

The web console answers inside the browser. It does **not** embed a terminal
widget and no tmux process is involved.

## One surface: chat

`WS /api/chat/:target` — `pi --mode rpc` inside the target container, JSONL
protocol. There is no terminal view and no `tmux attach` any more; the browser is
the only client.

What that changes for the target container: it needs no `tmux`, no TUI session,
and nothing is spawned behind the operator's back except the chat process itself.

## Why a separate pi process

`pi --mode rpc` is its own process, with its own conversation. That is what makes
a structured web UI possible at all:

- the harness controls the lifecycle (spawn on first attach, reap when idle) and
  restarts it when the provider config changes;
- `get_messages` on attach replays the whole history, so reloading the page or
  restarting `harness-web` resumes the same conversation;
- `--session-id webchat` keeps the chat in one persistent session, separate from
  anything else running in the container.

If you already run a TUI in that container, the two do not share context. The chat
is the canonical surface now; the TUI is optional and independent.

Set `CHAT_PI_ARGS=--mode rpc --no-session` for an ephemeral chat that leaves no
session file behind.

## Git guard (approval before any git write)

A pi extension shipped by the harness (`server/assets/harness-git-guard.js`) hooks
`tool_call` and raises a `confirm` dialog for any mutating git command — so the
operator is the only one who can approve a commit, push, reset, or a write into
`.git/`. Read-only commands (`status`, `log`, `diff`, `show`, …) run silently.
Details and limits: [GIT-GUARD.md](GIT-GUARD.md).

## Extension dialogs

Extensions can ask the user something (`select`, `confirm`, `input`, `editor`).
In RPC mode those requests **block the run** until the client answers with an
`extension_ui_response` carrying the same id. The chat renders them as a modal
(`UiDialog`) and answers through `{kind:"ui_response"}`; the server writes the
record with `sendNoReply()` because it produces no command response of its own.

Fire-and-forget requests (`notify`, `setStatus`, `setWidget`, `setTitle`,
`set_editor_text`) are ignored — they never block.

## Images and context limits

### Pasting images

Paste a screenshot straight into the composer (`Ctrl+V`), or drop image files on
it. The bytes never touch disk: the browser converts them to base64 and the prompt
is sent as `{ kind:"prompt", images:[{type:"image", data, mimeType}] }`, which pi
forwards to the model as an `ImageContent` block.

Limits: 4 images, 5 MB each (base64 ≈ 6.7 MB), `png|jpeg|webp|gif`. Non-image files
still go through the 📎 button, which stages them in the container instead.

**The model must support images.** pi's `Model.input` reports this; the composer
warns when the selected model is text-only. DeepSeek, Groq and most local models
are text-only — pi accepts the prompt but silently omits the image, and the model
then answers that it cannot see it. Enable *"model รองรับรูปภาพ"* on a provider
(Gemini / GPT / Claude presets already have it) to make pasting useful.

### Context window and max output

pi defaults an unknown model to 128k context, which makes compaction fire far too
early on a 1M model. The Settings form therefore takes two optional numbers per
provider:

| Field | Effect |
|---|---|
| `context window (tokens)` | becomes `contextWindow` on every model of that provider → drives pi's compaction threshold and the header meter |
| `max output` | becomes `maxTokens` |

A per-model value still overrides the provider default. Presets ship sensible
values (DeepSeek 1M / 8192, Anthropic 200k / 16384, Gemini 1M). After changing
them, save the provider — models.json is republished and the chat process restarts.

## Split view and the Git panel toggle

Two controls in the sidebar's second row:

| Control | Effect |
|---|---|
| **⇅ Split n/4** | Adds a pane, up to four. Clicking a container card fills the *active* pane (thin blue bar on its left edge); cards show `1`, `2`, `3`, `4` (or `1·2` when open twice) |
| **⇆ / ⇅** | Only with exactly two panes: flips stacked (top/bottom) versus side-by-side |
| **Git** (in each chat header, beside the model picker) | Opens the git panel for *that* pane's container and makes the pane active; pressing it again closes the panel. A `✕` in the panel header closes it too |

Layout is a CSS grid driven by `data-cols` / `data-rows`:

| Panes | Shape |
|---|---|
| 1 | full area |
| 2 | 2 rows or 2 columns, per the orientation toggle |
| 3–4 | 2 × 2; an unused cell shows “+ เพิ่มหน้าจอ” |

Details:

- Each pane has its own WebSocket and its own `pi --mode rpc` process, so four
  containers can stream at the same time. Two panes on the *same* container share
  one process (refcounted in `lib/chat-session.ts`).
- The git panel follows the **active** pane's container, so it never shows one
  repository's history while you type into another. Because the toggle lives in
  each chat header, the button identifies exactly which container it will show;
  the button is highlighted only on the pane that owns the visible panel.
- Pane composition, orientation and git visibility persist in `localStorage`;
  panes whose container leaves `TARGET_CONTAINERS` are emptied on the next refresh.
- A pane's `✕` (visible on hover) closes it.
- Below 1180 px the git panel hides itself, so a split keeps every chat usable.

## Git panel

The chat sits on the left; the right column shows git history (read-only):
current branch, ahead/behind, a count of uncommitted files, and the last 40
commits. Clicking a commit expands `git show --stat` for it.

### Multiple repositories (FE + BE)

A project often keeps separate repositories inside one workspace. The panel
discovers every `.git` at or below the container's workspace
(`find <workspace> -maxdepth 3 -name .git`), which also matches worktrees and
submodules where `.git` is a file:

```
/home/sandboxuser/workspace/
├── fe/.git      ← tab "fe"   branch + dirty count
└── be/.git      ← tab "be"
```

- The header has two compact selects: **which folder** (repository) and **which
  branch** of it to inspect. No tabs.
- Selecting a different branch shows that branch's history and adds a notice
  saying which branch is actually checked out, so a read of another branch is
  never mistaken for the working state.
- Both selections are remembered per container in `localStorage`; changing the
  folder clears the branch, since a branch belongs to one repository.
- Only the selected repository's commits are fetched; all statuses are fetched
  together (bounded to 12 repositories).
- Branch names are validated (`isSafeRef`: no leading `-`, no `..`, no
  whitespace) before they reach an argv slot.
- `GIT_SCAN_DEPTH` (default 3) controls how deep the search goes.

If the container's `WORKDIR` is the home directory rather than the project, this
is what makes the panel work — an earlier version assumed `WORKDIR` *was* the
repository and surfaced `fatal: not a git repository`. With no repository at all,
the panel says so instead of printing git's error.

### Behaviour

- Polls every 20 s, plus a manual refresh button, so commits the agent makes
  appear without reloading.
- Hidden below 1180 px so the chat keeps its width on a laptop.
- Every scrolling pane in the UI uses one scrollbar style: 6 px, transparent
  until the pointer enters the pane, then a muted thumb. Nothing overlaps
  content.
- Commands are fixed argv (`git -C <root> log|status|show`); the only
  request-derived values are a clamped numeric limit, a validated sha, and a
  repository root that must be one of the discovered ones
  (docs/API.md, `server/src/lib/git-parse.ts`).

## Rendering thinking

Reasoning models stream `thinking_start` → `thinking_delta…` → `thinking_end`
before the answer (`message_update.contentIndex` keeps the two blocks separate).
Both the live message and the final message from `get_messages` carry
`{ type: "thinking", thinking }` blocks.

The chat renders them as a **collapsed** section under the assistant text:

- collapsed by default, so a long reasoning trace does not push the answer away;
- the header shows the first line as a preview plus a pulsing dot while the
  model is still thinking;
- click to expand inline (violet rule, 420px max height with its own scroll);
- `thinking_end` / `message_end` replace the streamed text with the authoritative
  value, so what you expand is what pi recorded.

A `redacted` block (provider withheld the text) has no visible content and is
skipped.

## Context window and compaction

**Already automatic.** pi compacts the conversation when the context window nears
its limit (`compaction_start` with reason `threshold`/`overflow`, then a summary
that replaces the older turns) and retries automatically on overflow. Nothing has
to be enabled, and no tokenizer is needed here.

The header shows a meter so the operator can see it coming:

| | |
|---|---|
| Source | `get_session_stats` → `contextUsage: { tokens, contextWindow, percent }` — the same figure pi uses for its own decision, reported by the provider |
| Refresh | on attach, after `agent_settled`, and after `compaction_end` |
| Colours | green < 60%, amber ≥ 60%, red ≥ 85% |
| `compacting…` | shown while `compaction_start` → `compaction_end` is in flight |
| Tooltip | tokens used / window, percentage, accumulated cost |

`contextUsage.tokens` and `percent` are `null` right after a compaction until the
next assistant response reports real usage — the meter shows `…` in that window
rather than guessing.

Both manual controls are exposed:

| Control | Where | RPC |
|---|---|---|
| Context meter | composer, bottom-left | `get_session_stats` |
| `auto-compact` checkbox | composer, bottom-left (next to the meter) | `set_auto_compaction` |
| **Compact** button | header, right of the model picker | `compact` |

`compact` is an LLM call, so it uses a 300 s timeout and the button is disabled
while a run or another compaction is in progress. pi answers
`success:false, error:"Nothing to compact (session too small)"` when the history
is too short — that message is shown as-is rather than being treated as a crash.

## Attachments and @-mentions

The composer can reference files in the target's workspace and stage uploads for
the agent to read:

| Action | What happens |
|---|---|
| Type `@` | Opens the workspace browser (`GET /api/files/:target`) — click a file to insert `@path/to/file` |
| Pick a folder | Inserts `@folder` so the agent can list it itself |
| 📎 attach | Uploads bytes to `/tmp/harness-uploads/…` **inside the container** (`POST /api/files/:target`), then inserts that path |

Notes:

- Uploads go to the container's `/tmp`, not the workspace, so tagging a file does
  not dirty `git status`.
- RPC mode does not expand `@file` arguments (docs/rpc.md). The mention is plain
  text in the prompt; the agent then uses its own `read`/`bash` tools on that path,
  which is the same workspace the chat runs in.
- Max upload 16 MiB. Filenames are sanitised (`\p{L}\p{N}\p{M}` plus a few
  punctuation characters; whitespace becomes `_` so the mention does not break).

## Process lifetime

```
browser tab ──WS──> harness-web ──registry──> pi --mode rpc (in container)
```

- One process per target, created on first attach, shared by all viewers.
- **pi reads `models.json` at startup only.** RPC mode has no reload command, so
  changing the provider config (or adding a model) drops the running process:
  `resetChats()` is called after every provider save. A `set_model` that fails
  with *Model not found* also resets that target and closes the socket (4500) so
  the client reconnects against a process that can see the model.
- Closing a tab **detaches a viewer**, it does not kill pi.
- `CHAT_IDLE_MS` (default 15 min) with zero viewers reaps the process. The next
  attach respawns it and `--session-id` reloads the history.
- Server shutdown (`shutdownChats()`) closes stdin, which is pi's orderly
  shutdown path (docs/rpc.md § Shutdown).

## Wire protocol

See [API.md](API.md#ws-apichattarget). One JSON object per TEXT frame.

The server sends raw pi session events (`message_start`, `message_update`,
`tool_execution_*`, …) and the browser reconstructs the conversation. Keeping
the server a relay means the same event stream can drive other views later, and
it never has to parse model output.

## Implementation map

| Concern | File |
|---|---|
| JSONL framing (LF-only, UTF-8 safe) | `server/src/lib/jsonl.ts` |
| Command/response correlation | `server/src/lib/pi-rpc.ts` |
| Spawn via `docker exec`, registry, idle reap | `server/src/lib/chat-session.ts` |
| WS protocol | `server/src/routes/chat.ts` |
| Client reducer + reconnect | `web/src/hooks/useChat.ts` |
| Rendering | `web/src/components/ChatView.tsx`, `RichText.tsx` |

`Tty: false` is mandatory for the exec. A TTY would echo stdin, translate LF to
CRLF, and apply line discipline to the protocol stream.

## Security notes

- The container name is resolved against `TARGET_CONTAINERS` before any Docker
  call (`resolveTarget`), exactly like the terminal route.
- `CHAT_PI_ARGS` and `PI_BIN` are **server configuration**, never request input.
- The browser can only send `prompt`, `abort`, `refresh`. It cannot choose a
  command, a binary, a working directory, or env vars.
- Prompt size is capped at 256 KiB.
- Model output is rendered as React nodes only — never
  `dangerouslySetInnerHTML` — so a model cannot inject HTML.

## Verified

| Check | Result |
|---|---|
| `npm --prefix server test` | 34/34 pass (incl. JSONL + PiRpc) |
| `tsc --noEmit` server + web | clean |
| `vite build` | ok |
| Snapshot → prompt → stream → refresh over WS | verified |
| `tool_execution_start/update/end` rendered | verified |

Not verified in this sandbox (no Docker daemon): the `docker exec` spawn path
itself and the proxy round-trip. Everything above except that hop was exercised
against a real `pi` process.
