/** Git history client — read-only, served by the harness from inside the container. */

export type GitCommit = {
  sha: string;
  short: string;
  author: string;
  date: string;
  subject: string;
};

export type RepoSummary = {
  root: string;
  name: string;
  branch: string | null;
  ahead: number;
  behind: number;
  dirty: number;
  error: string | null;
};

export type GitInfo = {
  repo: boolean;
  root: string | null;
  roots: string[];
  repos: RepoSummary[];
  branches: string[];
  viewBranch: string | null;
  branch: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  dirty: number;
  commits: GitCommit[];
  error: string | null;
};

/**
 * `root` selects one of the repositories the server discovered (absolute path,
 * validated server-side against that list).
 */
export async function fetchGit(
  target: string,
  limit = 40,
  root?: string,
  branch?: string,
): Promise<GitInfo> {
  const query = new URLSearchParams({ limit: String(limit) });
  if (root) query.set("root", root);
  if (branch) query.set("branch", branch);
  const res = await fetch(`/api/git/${encodeURIComponent(target)}?${query}`);
  if (!res.ok) throw new Error(await errorText(res));
  return (await res.json()) as GitInfo;
}

export async function fetchCommit(
  target: string,
  sha: string,
  root?: string,
): Promise<{ sha: string; stat: string }> {
  const suffix = root ? `?root=${encodeURIComponent(root)}` : "";
  const res = await fetch(
    `/api/git/${encodeURIComponent(target)}/commit/${encodeURIComponent(sha)}${suffix}`,
  );
  if (!res.ok) throw new Error(await errorText(res));
  return (await res.json()) as { sha: string; stat: string };
}

async function errorText(res: Response): Promise<string> {
  const body = await res.json().catch(() => null);
  return body?.error?.message ?? `HTTP ${res.status}`;
}
