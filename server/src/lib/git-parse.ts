/**
 * Pure git parsing + argv building. No dockerode import, so the rules that keep
 * a request out of a command line are unit-testable directly.
 */

export type GitCommit = {
  sha: string;
  short: string;
  author: string;
  date: string;
  subject: string;
};

export type StatusSummary = {
  branch: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  dirty: number;
};

const LIMIT_MAX = 200;
const LIMIT_DEFAULT = 40;
const SHA_RE = /^[0-9a-fA-F]{4,40}$/;
// 0x1f between fields, 0x1e between records — impossible in a commit subject
// produced by git's own %s, so no escaping is needed.
const FIELDS = "\x1f";
const RECORDS = "\x1e";

export function clampLimit(raw: string | undefined): number {
  const value = Number(raw ?? LIMIT_DEFAULT);
  if (!Number.isFinite(value)) return LIMIT_DEFAULT;
  return Math.min(LIMIT_MAX, Math.max(1, Math.trunc(value)));
}

/**
 * A ref that is safe to place in an argv slot: no leading dash (would be read as
 * a flag), no `..`, no whitespace, no shell metacharacters.
 */
const REF_RE = /^[A-Za-z0-9_][A-Za-z0-9._/-]{0,199}$/;

export function isSafeRef(ref: string): boolean {
  return REF_RE.test(ref) && !ref.includes("..") && !ref.endsWith("/") && !ref.endsWith(".lock");
}

export function buildLogArgv(root: string, limit: number, branch?: string): string[] {
  const argv = [
    "git",
    "-C",
    root,
    "log",
    `--max-count=${clampLimit(String(limit))}`,
    `--pretty=format:%H${FIELDS}%h${FIELDS}%an${FIELDS}%ar${FIELDS}%s${RECORDS}`,
  ];
  if (branch) {
    if (!isSafeRef(branch)) throw new Error("invalid branch");
    argv.push(branch);
  }
  return argv;
}

export function buildBranchesArgv(root: string): string[] {
  return ["git", "-C", root, "branch", "--list", "--format=%(refname:short)"];
}

export function parseBranches(output: string): string[] {
  const seen = new Set<string>();
  for (const line of output.split("\n")) {
    const name = line.trim();
    if (name && !name.includes(" ")) seen.add(name);
  }
  return [...seen].sort((a, b) => a.localeCompare(b));
}

export function buildStatusArgv(root: string): string[] {
  return ["git", "-C", root, "status", "--porcelain=v1", "-b"];
}

export function buildShowArgv(root: string, sha: string): string[] {
  if (!SHA_RE.test(sha)) throw new Error("invalid sha");
  return ["git", "-C", root, "show", "--stat", "--no-color", "--format=%H%n%an%n%ar%n%s%n", sha];
}

export function parseLog(output: string): GitCommit[] {
  const commits: GitCommit[] = [];
  for (const record of output.split(RECORDS)) {
    const line = record.replace(/^\n+/, "");
    if (!line) continue;
    const parts = line.split(FIELDS);
    if (parts.length < 5) continue;
    const [sha, short, author, date, ...rest] = parts;
    commits.push({
      sha: sha ?? "",
      short: short ?? "",
      author: author ?? "",
      date: date ?? "",
      // A subject is arbitrary text: re-join what the separator split, then
      // drop the separator characters themselves so they cannot leak into the UI.
      subject: rest.join(FIELDS).replace(/[\x1f\x1e]/g, "").trim(),
    });
  }
  return commits.filter((c) => c.sha);
}

/** Parse `git status --porcelain=v1 -b`. */
export function parseStatus(output: string): StatusSummary {
  const lines = output.split("\n").filter((l) => l.length > 0);
  const summary: StatusSummary = { branch: null, upstream: null, ahead: 0, behind: 0, dirty: 0 };

  for (const line of lines) {
    if (!line.startsWith("## ")) {
      summary.dirty += 1;
      continue;
    }
    const header = line.slice(3).trim();
    // "main...origin/main [ahead 2, behind 1]" | "main...origin/main" | "main"
    const [branchPart, trackingPart] = header.split(" [");
    const [local, upstream] = (branchPart ?? "").split("...");
    summary.branch = local?.trim() ?? null;
    summary.upstream = upstream?.trim() ?? null;
    const tracking = trackingPart?.replace("]", "") ?? "";
    const ahead = /ahead (\d+)/.exec(tracking);
    const behind = /behind (\d+)/.exec(tracking);
    summary.ahead = ahead ? Number(ahead[1]) : 0;
    summary.behind = behind ? Number(behind[1]) : 0;
  }

  return summary;
}

