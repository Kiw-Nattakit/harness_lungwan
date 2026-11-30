/**
 * GitPanel — read-only history of the target's workspace, beside the chat.
 *
 * A workspace often holds several repositories (FE, BE). Instead of tabs, the
 * header has two selects: which folder, and which branch of it to inspect. Both
 * are remembered per container.
 *
 * Polls while visible so commits the agent makes show up without a reload.
 */

import { useCallback, useEffect, useRef, useState } from "react";

import { fetchCommit, fetchGit, type GitInfo } from "../lib/git";

const POLL_MS = 20000;
const LIMIT = 40;
const STAT_CACHE = 40;

function readPref(key: string): string | undefined {
  try {
    return window.localStorage.getItem(key) ?? undefined;
  } catch {
    return undefined;
  }
}

function writePref(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    /* storage can be blocked; the choice still applies to this session */
  }
}

export function GitPanel({ target, onClose }: { target: string; onClose?: () => void }) {
  const [info, setInfo] = useState<GitInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [openSha, setOpenSha] = useState<string | null>(null);
  const [stats, setStats] = useState<Record<string, string>>({});
  const [statError, setStatError] = useState<string | null>(null);
  const [root, setRoot] = useState<string | undefined>(() =>
    readPref(`harness.git.root.${target}`),
  );
  const [branch, setBranch] = useState<string | undefined>(() =>
    readPref(`harness.git.branch.${target}`),
  );
  const cacheRef = useRef<string[]>([]);

  const chooseRepo = useCallback(
    (next: string) => {
      setRoot(next);
      // A branch belongs to a repository, so the selection cannot carry over.
      setBranch(undefined);
      writePref(`harness.git.root.${target}`, next);
      try {
        window.localStorage.removeItem(`harness.git.branch.${target}`);
      } catch {
        /* ignore */
      }
    },
    [target],
  );

  const chooseBranch = useCallback(
    (next: string) => {
      setBranch(next);
      writePref(`harness.git.branch.${target}`, next);
    },
    [target],
  );

  const load = useCallback(async () => {
    setRefreshing(true);
    try {
      setInfo(await fetchGit(target, LIMIT, root, branch));
      setError(null);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [target, root, branch]);

  // Reset only when the container changes. Clearing on every reload made the
  // header's selects unmount and reappear while switching repository or branch,
  // which looked like the control "jumping away".
  useEffect(() => {
    setInfo(null);
    setStats({});
    setOpenSha(null);
    setLoading(true);
    cacheRef.current = [];
  }, [target]);

  useEffect(() => {
    void load();
    const id = window.setInterval(() => void load(), POLL_MS);
    return () => window.clearInterval(id);
  }, [load]);

  // Keep the last known option lists so a slow or empty response cannot blank a
  // <select> that the operator is currently using.
  const reposRef = useRef<GitInfo["repos"]>([]);
  if (info && info.repos.length > 0) reposRef.current = info.repos;
  const branchesRef = useRef<string[]>([]);
  if (info && info.branches.length > 0) branchesRef.current = info.branches;

  const toggleCommit = async (sha: string) => {
    if (openSha === sha) {
      setOpenSha(null);
      return;
    }
    setOpenSha(sha);
    setStatError(null);
    if (stats[sha]) return;
    try {
      const result = await fetchCommit(target, sha, root);
      cacheRef.current.push(sha);
      if (cacheRef.current.length > STAT_CACHE) {
        const oldest = cacheRef.current.shift();
        if (oldest) {
          setStats((prev) => {
            const next = { ...prev };
            delete next[oldest];
            return next;
          });
        }
      }
      setStats((prev) => ({ ...prev, [sha]: result.stat }));
    } catch (err) {
      setStatError((err as Error).message);
    }
  };

  const repos = info?.repos.length ? info.repos : reposRef.current;
  const showRepoSelect = repos.length > 1;
  const branches = info?.branches.length ? info.branches : branchesRef.current;
  const currentRepo = repos.find((r) => r.root === info?.root);
  // Use the pending choices as the select values, so a click is reflected
  // immediately instead of snapping back to the previous value until the fetch
  // returns.
  const selectedRoot = root ?? info?.root ?? "";
  const selectedBranch = branch ?? info?.viewBranch ?? "";
  const viewingOther = Boolean(
    info?.viewBranch && currentRepo?.branch && info.viewBranch !== currentRepo.branch,
  );

  return (
    <aside className="git">
      <header className="git-head">
        <span className="git-title">Git</span>

        {showRepoSelect ? (
          <select
            className="git-select"
            value={selectedRoot}
            onChange={(e) => chooseRepo(e.target.value)}
            title="เลือกโฟลเดอร์ (repository)"
            aria-label="เลือก repository"
          >
            {repos.map((repo) => (
              <option key={repo.root} value={repo.root}>
                {repo.name}
                {repo.dirty > 0 ? ` ●${repo.dirty}` : ""}
              </option>
            ))}
          </select>
        ) : (
          currentRepo && (
            <span className="git-repo" title={currentRepo.root}>
              {currentRepo.name}
            </span>
          )
        )}

        {branches.length > 0 && (
          <select
            className="git-select git-select-branch"
            value={selectedBranch}
            onChange={(e) => chooseBranch(e.target.value)}
            title="เลือก branch ที่จะดูประวัติ"
            aria-label="เลือก branch"
          >
            {info?.viewBranch && !branches.includes(info.viewBranch) && (
              <option value={info.viewBranch}>{info.viewBranch}</option>
            )}
            {branches.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
        )}

        <span className="git-badges">
          {info?.repo && info.ahead > 0 && (
            <span className="git-badge git-ahead" title={`${info.ahead} commit ที่ยังไม่ push`}>
              ↑{info.ahead}
            </span>
          )}
          {info?.repo && info.dirty > 0 && (
            <span className="git-badge git-dirty" title={`${info.dirty} ไฟล์ที่ยังไม่ commit`}>
              ●{info.dirty}
            </span>
          )}
        </span>

        {onClose && (
          <button
            type="button"
            className="git-close"
            onClick={onClose}
            title="ซ่อนแผง Git"
            aria-label="ซ่อนแผง Git"
          >
            ✕
          </button>
        )}

        <button
          type="button"
          className={`git-refresh${refreshing ? " git-refresh-busy" : ""}`}
          onClick={() => void load()}
          title="รีเฟรช"
          aria-label="รีเฟรช git"
        >
          ↻
        </button>
      </header>

      {viewingOther && (
        <div className="git-note">
          ดูประวัติของ <b>{info?.viewBranch}</b> — branch ที่ checkout อยู่คือ{" "}
          <b>{currentRepo?.branch}</b>
        </div>
      )}

      <div className="git-list thin-scroll">
        {loading && !info && <div className="git-empty">กำลังโหลด…</div>}

        {!loading && error && <div className="git-empty git-error">{error}</div>}

        {info && !info.repo && <div className="git-empty">{info.error ?? "ไม่พบ git repository"}</div>}

        {info?.repo && info.commits.length === 0 && !info.error && (
          <div className="git-empty">ยังไม่มี commit</div>
        )}

        {info?.repo &&
          info.commits.map((commit) => {
            const open = openSha === commit.sha;
            return (
              <div className={`git-item${open ? " git-item-open" : ""}`} key={commit.sha}>
                <button
                  type="button"
                  className="git-item-head"
                  onClick={() => void toggleCommit(commit.sha)}
                  aria-expanded={open}
                >
                  <span className="git-sha">{commit.short}</span>
                  <span className="git-subject" title={commit.subject}>
                    {commit.subject || "(ไม่มีข้อความ)"}
                  </span>
                  <span className="git-meta">
                    {commit.author} · {commit.date}
                  </span>
                </button>
                {open && (
                  <pre className="git-stat thin-scroll">
                    {stats[commit.sha] ?? (statError ? `อ่านไม่ได้: ${statError}` : "กำลังโหลด…")}
                  </pre>
                )}
              </div>
            );
          })}
      </div>
    </aside>
  );
}
