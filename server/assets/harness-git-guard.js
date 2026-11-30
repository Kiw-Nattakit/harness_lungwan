/**
 * harness-git-guard — a pi extension that gates every mutating git command
 * behind an explicit approval by the operator.
 *
 * Installed by Harness_LungWan into <agentDir>/extensions/ inside the target
 * container. In RPC mode `ctx.ui.confirm()` becomes an `extension_ui_request`,
 * which the web console renders as a modal — so the person at the browser is the
 * only one who can approve a git write.
 *
 * Plain JavaScript on purpose: no imports, so it loads regardless of where pi is
 * installed inside the container.
 *
 * Known limit: a script that runs git internally (`./deploy.sh`) is not visible
 * here — the guard only sees the command text it is given.
 * Set `HARNESS_GIT_GUARD=0` in the container to disable.
 */

/** Subcommands that never write to the repository. */
const PLAIN_READ = new Set([
  "status",
  "log",
  "diff",
  "show",
  "rev-parse",
  "rev-list",
  "ls-files",
  "ls-tree",
  "cat-file",
  "blame",
  "grep",
  "shortlog",
  "describe",
  "name-rev",
  "whatchanged",
  "show-ref",
  "for-each-ref",
  "merge-base",
  "check-ignore",
  "count-objects",
  "verify-commit",
  "verify-tag",
  "help",
  "version",
]);

/**
 * Subcommands that are read-only only in their listing form.
 * `bare` = running it with no arguments is also read-only.
 */
const LIST_ONLY = {
  branch: { bare: true, lists: ["-l", "--list"] },
  tag: { bare: true, lists: ["-l", "--list", "-n", "--contains", "--sort", "--format"] },
  remote: { bare: true },
  worktree: { bare: true, lists: ["list"] },
  reflog: { bare: true, lists: ["show"] },
  submodule: { bare: true, lists: ["status", "summary"] },
  notes: { bare: true, lists: ["list", "show"] },
  lfs: { bare: true, lists: ["ls-files", "env", "status", "track"] },
  // `git stash` with no arguments SAVES a stash — never treat it as a listing.
  stash: { bare: false, lists: ["list", "show"] },
  config: { bare: false, lists: ["--get", "--get-all", "--get-regexp", "--list", "-l"] },
};

/**
 * Flags that turn a listable subcommand into an action, per subcommand.
 * (`-a` is "list all branches" but "annotated tag", so a single global list
 * would be wrong in one direction or the other.)
 */
const MUTATING_FLAGS = {
  branch: [
    "-d",
    "-D",
    "--delete",
    "-m",
    "-M",
    "--move",
    "-f",
    "--force",
    "-u",
    "--set-upstream-to",
    "--unset-upstream",
    "--edit-description",
  ],
  tag: ["-a", "-d", "-D", "--delete", "-f", "--force", "-m", "--message", "-s", "--sign", "-u"],
  remote: [],
  config: [],
  worktree: [],
  reflog: [],
  submodule: [],
  notes: [],
  lfs: [],
  stash: [],
};

const WRAPPERS = new Set(["sudo", "env", "time", "command", "exec", "nohup", "builtin", "nice"]);

/** Split a shell line into command segments (over-approximation is fine). */
function segments(command) {
  return String(command)
    .replace(/\$\(/g, " ; ")
    .replace(/`/g, " ; ")
    .split(/[\n;]|&&|\|\||\|/)
    .map((part) => part.trim())
    .filter(Boolean);
}

/** { subcommand, args } when this segment invokes git directly, else null. */
function gitInvocation(segment) {
  const tokens = segment
    .split(/\s+/)
    .filter(Boolean)
    .filter((token) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(token));

  let index = 0;
  while (index < tokens.length && WRAPPERS.has(tokens[index])) index += 1;
  const program = tokens[index];
  if (!program) return null;
  if (program !== "git" && !program.endsWith("/git")) return null;

  const rest = tokens.slice(index + 1);
  for (let i = 0; i < rest.length; i += 1) {
    const token = rest[i];
    // Global flags that consume the next token.
    if (
      token === "-C" ||
      token === "-c" ||
      token === "--git-dir" ||
      token === "--work-tree" ||
      token === "--namespace"
    ) {
      i += 1;
      continue;
    }
    if (token.startsWith("-")) continue;
    return { subcommand: token, args: rest.slice(i + 1) };
  }
  return { subcommand: null, args: [] };
}

function isReadOnly(segment) {
  const invocation = gitInvocation(segment);
  if (!invocation) return true;
  const { subcommand, args } = invocation;

  if (!subcommand) return true; // bare `git` prints help
  if (PLAIN_READ.has(subcommand)) return true;

  const spec = LIST_ONLY[subcommand];
  if (!spec) return false;

  const mutating = MUTATING_FLAGS[subcommand] || [];
  if (args.some((arg) => mutating.includes(arg))) return false;
  const lists = spec.lists || [];
  if (lists.some((flag) => args.includes(flag))) return true;
  if (args.some((arg) => !arg.startsWith("-"))) return false; // a positional is usually an action
  return Boolean(spec.bare);
}

/** Every mutating git segment in a command line. */
function riskySegments(command) {
  const text = String(command);
  if (!/\bgit\b/.test(text)) return [];
  return segments(text).filter((segment) => gitInvocation(segment) !== null && !isReadOnly(segment));
}

/** Writes into the repository metadata directory. */
function touchesGitDir(path) {
  if (typeof path !== "string") return false;
  return /(^|\/)\.git(\/|$)/.test(path.replace(/\\/g, "/"));
}

/**
 * How long (ms) the approval modal stays open before it auto-denies. Without
 * this, a mutating git command blocks the run forever while waiting for a
 * response that may never come (operator away from the browser). Auto-deny
 * turns an infinite hang into a visible, recoverable "blocked" result.
 * Tunable per container via HARNESS_GIT_GUARD_TIMEOUT_MS.
 */
const APPROVAL_TIMEOUT_MS = Number(process.env.HARNESS_GIT_GUARD_TIMEOUT_MS) || 120_000;

export default function gitGuard(pi) {
  if (process.env.HARNESS_GIT_GUARD === "0") return;

  pi.on("tool_call", async (event, ctx) => {
    const name = event && event.toolName;
    const input = (event && event.input) || {};

    const targets = [];
    if (name === "bash" && typeof input.command === "string") {
      targets.push(...riskySegments(input.command));
    } else if ((name === "write" || name === "edit") && touchesGitDir(input.path)) {
      targets.push(String(input.path));
    }
    if (targets.length === 0) return;

    const preview = targets.join("\n");
    const approved = await ctx.ui.confirm(
      "ต้องอนุมัติ: คำสั่ง Git ที่เขียนข้อมูล",
      `pi ต้องการทำสิ่งนี้:\n\n${preview}\n\nอนุญาตหรือไม่? (ไม่ตอบภายใน ${Math.round(
        APPROVAL_TIMEOUT_MS / 1000,
      )} วินาที จะปฏิเสธอัตโนมัติ)`,
      { timeout: APPROVAL_TIMEOUT_MS },
    );

    if (!approved) {
      return {
        block: true,
        reason:
          "ผู้ใช้ปฏิเสธคำสั่ง git นี้ — pi ต้องไม่ commit/push/reset/checkout หรือแก้ .git เอง. " +
          "ให้แจ้งผู้ใช้ว่าต้องทำเอง หรือขออนุมัติใหม่พร้อมเหตุผลที่ชัดเจน",
      };
    }
    ctx.ui.notify("อนุมัติคำสั่ง git แล้ว", "warning");
    return;
  });
}

// Exported for the harness's own tests; harmless inside pi.
export { isReadOnly, riskySegments, gitInvocation };
