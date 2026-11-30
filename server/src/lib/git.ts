/**
 * Read-only git inspection inside a target container.
 *
 * The console never *changes* a repository: every command here is a query, the
 * argv is fixed server-side, and the only request-derived value is a commit sha
 * (validated against `^[0-9a-f]{4,40}$`) or a numeric limit. No shell is used.
 */

import { execCapture } from "./docker.ts";
import {
  buildBranchesArgv,
  buildLogArgv,
  buildShowArgv,
  buildStatusArgv,
  clampLimit,
  isSafeRef,
  parseBranches,
  parseLog,
  parseStatus,
  type GitCommit,
} from "./git-parse.ts";
import { workspaceRoot } from "./workspace.ts";

/** Bounds the number of `git status` calls a single request can trigger. */
const MAX_ROOTS = 12;
/** How deep below the workspace to look for `.git` (FE/BE siblings are depth 2). */
const SCAN_DEPTH = Math.min(6, Math.max(1, Number(process.env.GIT_SCAN_DEPTH ?? 3) || 3));

export type { GitCommit };

export type RepoSummary = {
  /** Absolute path inside the container. */
  root: string;
  /** Last path segment, for a compact tab label. */
  name: string;
  branch: string | null;
  ahead: number;
  behind: number;
  dirty: number;
  error: string | null;
};

export type GitInfo = {
  repo: boolean;
  /** Repository actually being shown (absolute path in the container). */
  root: string | null;
  /** Every repository found at or below the workspace, shallowest first. */
  roots: string[];
  /** Branch/dirty state for each repository — a project often has FE + BE. */
  repos: RepoSummary[];
  /** Local branches of the selected repository. */
  branches: string[];
  /** Branch whose history is being shown (defaults to the checked-out one). */
  viewBranch: string | null;
  branch: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  /** Number of files with uncommitted changes. */
  dirty: number;
  commits: GitCommit[];
  error: string | null;
};

/**
 * Locate git repositories at or below the workspace directory.
 *
 * A container's WORKDIR is often the home directory while the actual project is
 * one level down, so assuming the workspace *is* the repo produced
 * "fatal: not a git repository … stopping at filesystem boundary". `find` also
 * matches worktrees and submodules, where `.git` is a file rather than a folder.
 */
export async function findRepoRoots(target: string, workspace: string): Promise<string[]> {
  let output = "";
  try {
    output = await execCapture(target, [
      "find",
      workspace,
      "-maxdepth",
      String(SCAN_DEPTH),
      "-name",
      ".git",
      "-prune",
      "-print",
    ]);
  } catch {
    return [];
  }

  const roots = new Set<string>();
  for (const line of output.split("\n")) {
    const path = line.trim();
    if (!path.endsWith("/.git") && path !== ".git") continue;
    const root = path.slice(0, -"/.git".length) || "/";
    roots.add(root);
  }

  // Shallowest first: the workspace itself, then its children, then deeper.
  return [...roots].sort((a, b) => a.length - b.length || a.localeCompare(b));
}

/** Full overview for the side panel. Never throws for "not a repo". */
export async function readGitInfo(
  target: string,
  limitRaw?: string,
  rootOverride?: string,
  branchOverride?: string,
): Promise<GitInfo> {
  const empty: GitInfo = {
    repo: false,
    root: null,
    roots: [],
    repos: [],
    branches: [],
    viewBranch: null,
    branch: null,
    upstream: null,
    ahead: 0,
    behind: 0,
    dirty: 0,
    commits: [],
    error: null,
  };

  let workspace: string;
  try {
    workspace = await workspaceRoot(target);
  } catch (err) {
    // Container unreachable / stopped: report it, do not 500 the panel.
    return { ...empty, error: err instanceof Error ? err.message : "container unreachable" };
  }

  const roots = (await findRepoRoots(target, workspace)).slice(0, MAX_ROOTS);
  if (roots.length === 0) {
    return { ...empty, error: "workspace นี้ไม่มี git repository (หา .git ไม่พบ)" };
  }

  // Status of every repository, so the panel can show FE and BE side by side.
  const repos = await Promise.all(
    roots.map(async (root): Promise<RepoSummary> => {
      const name = root.split("/").filter(Boolean).pop() ?? root;
      try {
        const status = parseStatus(await execCapture(target, buildStatusArgv(root)));
        return { root, name, ...status, error: null };
      } catch (err) {
        return {
          root,
          name,
          branch: null,
          ahead: 0,
          behind: 0,
          dirty: 0,
          error: err instanceof Error ? err.message : "อ่าน git ไม่ได้",
        };
      }
    }),
  );

  // An override must be one of the roots we just discovered — a request can pick
  // between repositories, never point at an arbitrary path.
  const selected = rootOverride && roots.includes(rootOverride) ? rootOverride : roots[0];
  const current = repos.find((r) => r.root === selected);

  const branch = branchOverride && isSafeRef(branchOverride) ? branchOverride : undefined;

  try {
    const [logOut, branchOut] = await Promise.all([
      execCapture(target, buildLogArgv(selected!, clampLimit(limitRaw), branch)),
      execCapture(target, buildBranchesArgv(selected!)),
    ]);
    return {
      repo: true,
      root: selected ?? null,
      roots,
      repos,
      branches: parseBranches(branchOut),
      viewBranch: branch ?? current?.branch ?? null,
      branch: current?.branch ?? null,
      upstream: null,
      ahead: current?.ahead ?? 0,
      behind: current?.behind ?? 0,
      dirty: current?.dirty ?? 0,
      commits: parseLog(logOut),
      error: current?.error ?? null,
    };
  } catch (err) {
    return {
      ...empty,
      repo: true,
      root: selected ?? null,
      roots,
      repos,
      error: err instanceof Error ? err.message : "อ่าน git ไม่ได้",
    };
  }
}

/** `git show --stat` for one commit. */
export async function readCommit(
  target: string,
  sha: string,
  rootOverride?: string,
): Promise<{ sha: string; stat: string }> {
  const workspace = await workspaceRoot(target);
  const roots = await findRepoRoots(target, workspace);
  const root = rootOverride && roots.includes(rootOverride) ? rootOverride : (roots[0] ?? workspace);
  const output = await execCapture(target, buildShowArgv(root, sha));
  return { sha, stat: output };
}
