# Git guard — the agent cannot touch git without your approval

The chat runs `pi` inside your container, and `pi` has a `bash` tool. Left alone,
that means the agent can `git commit`, `git push`, `git reset --hard`, or rewrite
`.git` without asking. This document describes the control that stops it.

## How it works

A small pi extension (`server/assets/harness-git-guard.js`) is installed into each
target container at:

```
<agentDir>/extensions/harness-git-guard.js
```

pi auto-discovers extensions there, so the chat process loads it on start. The
extension subscribes to `tool_call`, which fires **before** a tool executes and can
block it.

```
agent asks to run `git commit -m x`
        │
        ▼
tool_call hook  ── mutating? ──▶ ctx.ui.confirm(...)
        │                              │
        │                    RPC: extension_ui_request (confirm)
        │                              ▼
        │                    web console renders a modal
        │                              │
        │               ┌──────────────┴──────────────┐
        │            อนุมัติ                        ยกเลิก
        │               │                              │
        └──── runs ─────┘                  { block: true, reason }
```

The approval is a normal `extension_ui_request`/`extension_ui_response` pair, so it
uses the same dialog plumbing as any other pi prompt (docs/CHAT.md).

The modal auto-denies after a timeout (default **120 s**, tunable per container via
`HARNESS_GIT_GUARD_TIMEOUT_MS`) so an unanswered dialog turns into a visible
"blocked" result instead of hanging the run forever.

## What is gated

**Allowed silently** — commands that only read:

`status log diff show rev-parse rev-list ls-files ls-tree cat-file blame grep
shortlog describe name-rev whatchanged show-ref for-each-ref merge-base
check-ignore count-objects verify-commit verify-tag help version`

plus the listing forms of `branch -l/-a`, `tag -l/-n`, `remote -v`, `stash list`,
`worktree list`, `config --get/--list`, `reflog show`, `submodule status`,
`notes list`, `lfs ls-files`.

**Requires approval** — everything else, including `commit push pull fetch add
reset clean checkout switch restore stash merge rebase revert cherry-pick rm mv
apply am tag -a/-d branch -d/-m/-D remote add/set-url config <write> gc prune
filter-branch update-ref worktree add submodule add/update clone init`.

Also gated: the `write` / `edit` tools when the path is inside `.git/`.

The parser understands compound commands and wrappers, so these are all caught:

```
cd repo && git commit -m x        git add .; git push
FOO=1 git push                    sudo git commit -m x
git -C /work commit -m x          /usr/bin/git commit
```

## Known limitation

The guard inspects **the command text it is handed**. If the agent runs a script
that calls git internally (`./deploy.sh`), or a pre-existing tool that shells out
to git, no git-looking command appears and nothing is asked.

That is not fixable by parsing — the agent has a full shell and write access to the
repository. Treat this as a guard against accidents and casual commits, not as a
hostile-agent containment boundary. If you need a hard boundary, run the container
with `.git` owned by another user, or give the agent a clone it cannot push to.

## Verified

`server/test/git-guard.test.ts` asserts 40+ command shapes, including the wrapper
and compound bypasses, plus these negative cases (`echo "git commit"`,
`grep -rn git README.md`, `cat .gitignore`, `npm run build`).

End-to-end against a real `pi --mode rpc` in a scratch repository:

| Step | Result |
|---|---|
| `git status && git diff a.txt` | ran, no dialog |
| `git commit a.txt -m "test commit"` | confirm dialog with the exact command |
| answered **cancel** | tool blocked, `isError=true`, reason returned to the model |
| repository afterwards | still 1 commit, working tree unchanged |

## Turning it off

Set `GIT_GUARD=0` in the harness `.env` to stop installing it (containers keep the
file that is already there), or `HARNESS_GIT_GUARD=0` **inside a container** to
disable it at runtime. Set `HARNESS_GIT_GUARD_TIMEOUT_MS` inside a container to
change how long the approval modal waits before auto-denying (default 120000).
