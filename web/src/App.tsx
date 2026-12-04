import { useCallback, useEffect, useMemo, useState } from "react";

import { fetchTargets, provision, type Target } from "./lib/api";
import { ChatView } from "./components/ChatView";
import { GitPanel } from "./components/GitPanel";
import { KnowledgeView } from "./components/KnowledgeView";
import { PolicyView } from "./components/PolicyView";
import { WorkspacesView } from "./components/WorkspacesView";
import { LoginView } from "./components/LoginView";
import { fetchAuth, logout } from "./lib/auth";
import { SettingsView } from "./components/SettingsView";
import { UsageView } from "./components/UsageView";

type Orientation = "col" | "row";

const MAX_PANES = 4;

/** Grid shape for a given pane count. 2 panes follow the orientation toggle. */
function gridFor(count: number, orientation: Orientation): { cols: number; rows: number } {
  if (count <= 1) return { cols: 1, rows: 1 };
  if (count === 2) return orientation === "row" ? { cols: 2, rows: 1 } : { cols: 1, rows: 2 };
  return { cols: 2, rows: 2 };
}

function readPref(key: string, fallback: string): string {
  try {
    return window.localStorage.getItem(key) ?? fallback;
  } catch {
    return fallback;
  }
}

function writePref(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    /* storage may be blocked */
  }
}

export default function App() {
  const [targets, setTargets] = useState<Target[]>([]);
  const [listError, setListError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [provisioning, setProvisioning] = useState(false);
  const [provisionMsg, setProvisionMsg] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [knowledgeOpen, setKnowledgeOpen] = useState(false);
  const [usageOpen, setUsageOpen] = useState(false);
  const [policyOpen, setPolicyOpen] = useState(false);
  const [workspacesOpen, setWorkspacesOpen] = useState(false);
  const [auth, setAuth] = useState<{ required: boolean; authenticated: boolean } | null>(null);

  // Up to four panes so several containers can be watched at once. `activePane`
  // decides which cell a card click fills and which one the git panel follows.
  const [panes, setPanes] = useState<(string | null)[]>(() => {
    try {
      const raw = JSON.parse(readPref("harness.panes", "[]")) as unknown;
      if (Array.isArray(raw)) {
        const cleaned = raw
          .filter((v): v is string | null => v === null || typeof v === "string")
          .slice(0, MAX_PANES);
        if (cleaned.length > 0) return cleaned;
      }
    } catch {
      /* fall through to a single pane */
    }
    return [null];
  });
  const [orientation, setOrientation] = useState<Orientation>(
    () => readPref("harness.split.orientation", "col") as Orientation,
  );
  const [activePane, setActivePane] = useState(0);
  const [gitOpen, setGitOpen] = useState(() => readPref("harness.git.open", "1") === "1");

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const t = await fetchTargets();
      setTargets(t);
      setListError(null);
    } catch (err) {
      setListError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  // Auth gate: `null` until the first /api/auth/me answers.
  const checkAuth = useCallback(async () => {
    try {
      setAuth(await fetchAuth());
    } catch {
      setAuth({ required: false, authenticated: true });
    }
  }, []);

  useEffect(() => {
    void checkAuth();
  }, [checkAuth]);

  // A session can expire while the tab is open; re-check cheaply.
  useEffect(() => {
    const id = window.setInterval(() => void checkAuth(), 60000);
    return () => window.clearInterval(id);
  }, [checkAuth]);

  useEffect(() => {
    void refresh();
    const id = window.setInterval(() => void refresh(), 10000);
    return () => window.clearInterval(id);
  }, [refresh]);

  const savePanes = useCallback((next: (string | null)[]) => {
    setPanes(next);
    writePref("harness.panes", JSON.stringify(next));
  }, []);

  /** Open a container that may not be in the fetched list yet. */
  const openByName = (name: string) => {
    const known = targets.find((t) => t.name === name);
    openCard(
      known ?? { name, running: true, image: null, workspace: null, inspectError: null },
    );
    void refresh();
  };

  const openCard = (t: Target) => {
    const index = Math.min(activePane, panes.length - 1);
    savePanes(panes.map((current, i) => (i === index ? t.name : current)));
  };

  const addPane = () => {
    if (panes.length >= MAX_PANES) return;
    const next = [...panes, null];
    savePanes(next);
    setActivePane(next.length - 1);
  };

  const closePane = (index: number) => {
    const next = panes.filter((_, i) => i !== index);
    const trimmed = next.length > 0 ? next : [null];
    savePanes(trimmed);
    setActivePane((current) => Math.max(0, Math.min(current >= index ? current - 1 : current, trimmed.length - 1)));
  };

  /** Drop panes whose container is no longer in the allowlist. */
  useEffect(() => {
    if (targets.length === 0) return;
    const names = new Set(targets.map((t) => t.name));
    if (panes.every((p) => p === null || names.has(p))) return;
    savePanes(panes.map((p) => (p && names.has(p) ? p : null)));
  }, [targets, panes, savePanes]);

  const flipOrientation = () => {
    setOrientation((prev) => {
      const next: Orientation = prev === "col" ? "row" : "col";
      writePref("harness.split.orientation", next);
      return next;
    });
  };

  /**
   * Git is per pane: pressing the header button on pane N shows that container's
   * history (and makes the pane active), pressing it again closes the panel.
   */
  const toggleGitFor = (index: number) => {
    if (!panes[index]) return;
    const showingThis = gitOpen && activePane === index;
    if (showingThis) {
      setGitOpen(false);
      writePref("harness.git.open", "0");
      return;
    }
    setActivePane(index);
    setGitOpen(true);
    writePref("harness.git.open", "1");
  };

  const startAll = async () => {
    setProvisioning(true);
    setProvisionMsg(null);
    try {
      const results = await provision();
      const failed = results.filter((r) => r.error);
      setProvisionMsg(
        failed.length === 0
          ? `พร้อมใช้งาน ${results.length} container`
          : `สำเร็จ ${results.length - failed.length}/${results.length} — ${failed
              .map((r) => `${r.name}: ${r.error}`)
              .join("; ")}`,
      );
    } catch (err) {
      setProvisionMsg((err as Error).message);
    } finally {
      setProvisioning(false);
      await refresh();
    }
  };

  const shown = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return targets;
    return targets.filter((t) => t.name.toLowerCase().includes(q));
  }, [targets, filter]);

  const grid = gridFor(panes.length, orientation);
  const cells = grid.cols * grid.rows;
  const activeTarget = panes[Math.min(activePane, panes.length - 1)] ?? panes.find(Boolean) ?? null;
  const hasPanes = panes.some(Boolean);

  if (auth === null) {
    return <div className="login-screen" />;
  }
  if (auth.required && !auth.authenticated) {
    return (
      <LoginView
        onLoggedIn={() => {
          setAuth({ required: true, authenticated: true });
          void refresh();
        }}
      />
    );
  }

  return (
    <div className="app">
      <aside className="sidebar">
        <header className="side-header">
          <div className="brand">
            <span className="brand-mark" aria-hidden />
            <div className="brand-text">
              <h1>Harness LungWan</h1>
              <p className="sub">pi · web console</p>
            </div>
          </div>
        </header>

        <div className="toolbar">
          <button
            className="btn btn-primary grow"
            onClick={() => void startAll()}
            disabled={provisioning}
          >
            {provisioning ? "กำลังเริ่ม…" : "Start all"}
          </button>
          <button
            className="btn btn-icon"
            onClick={() => void refresh()}
            disabled={loading}
            title="Refresh"
          >
            ↻
          </button>
          <button
            className="btn btn-icon"
            onClick={() => setWorkspacesOpen(true)}
            title="Workspaces — สร้าง container ใหม่จากเว็บ"
          >
            ＋
          </button>
          <button
            className="btn btn-icon"
            onClick={() => setPolicyOpen(true)}
            title="Policy — กฎที่ AI ต้องทำตามทุกข้อความ (มีผลทันที)"
          >
            ⚖
          </button>
          <button
            className="btn btn-icon"
            onClick={() => setKnowledgeOpen(true)}
            title="Knowledge — เอกสารที่ให้ AI ยึดเป็นแนวทาง"
          >
            ◫
          </button>
          <button
            className="btn btn-icon"
            onClick={() => setUsageOpen(true)}
            title="Usage — token และค่าใช้จ่าย"
          >
            ▤
          </button>
          <button
            className="btn btn-icon"
            onClick={() => setSettingsOpen(true)}
            title="ตั้งค่า AI Providers"
          >
            ⚙
          </button>
          {auth.required && (
            <button
              className="btn btn-icon"
              onClick={() => {
                void logout().then(() => {
                  setAuth({ required: true, authenticated: false });
                });
              }}
              title="ออกจากระบบ"
            >
              ⏻
            </button>
          )}
        </div>

        <div className="toolbar toolbar-2">
          <button
            className={`btn btn-xs grow${panes.length > 1 ? " btn-on" : ""}`}
            onClick={addPane}
            disabled={panes.length >= MAX_PANES}
            title={`เพิ่มหน้าจอ (สูงสุด ${MAX_PANES})`}
          >
            ⇅ Split {panes.length}/{MAX_PANES}
          </button>
          {panes.length === 2 && (
            <button
              className="btn btn-xs btn-icon"
              onClick={flipOrientation}
              title={orientation === "col" ? "สลับเป็นแบ่งซ้าย/ขวา" : "สลับเป็นแบ่งบน/ล่าง"}
            >
              {orientation === "col" ? "⇆" : "⇅"}
            </button>
          )}
        </div>

        {targets.length > 3 && (
          <input
            className="filter"
            placeholder="ค้นหา container…"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
        )}

        {provisionMsg && <p className="provision-msg">{provisionMsg}</p>}
        {listError && <p className="err">{listError}</p>}

        {targets.length === 0 && !loading && !listError && (
          <p className="muted">
            No targets. Set <code>TARGET_CONTAINERS</code> in <code>.env</code>.
          </p>
        )}

        <ul className="list">
          {shown.map((t) => {
            const openIn = panes
              .map((pane, index) => (pane === t.name ? index + 1 : null))
              .filter((n): n is number => n !== null);
            const inAny = openIn.length > 0;
            return (
              <li key={t.name}>
                <div
                  className={`card${inAny ? " card-active" : ""}`}
                  role="button"
                  tabIndex={0}
                  onClick={() => openCard(t)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      openCard(t);
                    }
                  }}
                  title={t.inspectError ?? `เปิดแชทกับ pi ใน ${t.name}`}
                >
                  <div className="card-head">
                    <span
                      className={`dot ${t.running ? "dot-on" : "dot-off"}`}
                      aria-hidden
                    />
                    <span className="card-name">{t.name}</span>
                    {panes.length > 1 && inAny && (
                      <span className="card-pane">{openIn.join("·")}</span>
                    )}
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      </aside>

      <main className="main">
        {!hasPanes ? (
          <div className="placeholder">
            <div className="placeholder-box">
              <div className="placeholder-icon" aria-hidden>
                ✦
              </div>
              <h2>เลือก container เพื่อเริ่ม</h2>
              <p className="muted">
                เลือก container ด้านซ้าย แล้วคุยกับ pi ได้จากหน้านี้เลย —
                เปิด Split เพื่อดูสอง container พร้อมกัน
              </p>
            </div>
          </div>
        ) : (
          <div className="workspace">
            <div
              className="panes"
              data-cols={grid.cols}
              data-rows={grid.rows}
            >
              {Array.from({ length: cells }, (_, index) => {
                const target = panes[index];
                const isActive = index === Math.min(activePane, panes.length - 1);
                if (target === undefined && index >= panes.length) {
                  return (
                    <div className="pane pane-ghost" key={`ghost-${index}`}>
                      <button
                        type="button"
                        className="pane-add"
                        onClick={addPane}
                        disabled={panes.length >= MAX_PANES}
                        title={`เพิ่มหน้าจอ (สูงสุด ${MAX_PANES})`}
                      >
                        + เพิ่มหน้าจอ
                      </button>
                    </div>
                  );
                }
                return (
                  <div
                    className={`pane${isActive ? " pane-active" : ""}`}
                    key={`pane-${index}`}
                    onMouseDown={() => setActivePane(index)}
                  >
                    {panes.length > 1 && (
                      <button
                        type="button"
                        className="pane-close"
                        onClick={() => closePane(index)}
                        title="ปิดหน้าจอนี้"
                        aria-label="ปิดหน้าจอนี้"
                      >
                        ✕
                      </button>
                    )}
                    {target ? (
                      <ChatView
                        target={target}
                        onOpenSettings={() => setSettingsOpen(true)}
                        gitActive={gitOpen && isActive}
                        onToggleGit={() => toggleGitFor(index)}
                      />
                    ) : (
                      <div className="pane-empty">เลือก container ให้หน้าจอนี้ ( pane {index + 1} )</div>
                    )}
                  </div>
                );
              })}
            </div>

            {gitOpen && activeTarget && (
              <GitPanel target={activeTarget} onClose={() => setGitOpen(false)} />
            )}
          </div>
        )}
      </main>

      {settingsOpen && <SettingsView onClose={() => setSettingsOpen(false)} />}
      {knowledgeOpen && <KnowledgeView onClose={() => setKnowledgeOpen(false)} />}
      {usageOpen && <UsageView onClose={() => setUsageOpen(false)} />}
      {policyOpen && <PolicyView onClose={() => setPolicyOpen(false)} />}
      {workspacesOpen && (
        <WorkspacesView
          onClose={() => setWorkspacesOpen(false)}
          onOpen={(name) => openByName(name)}
        />
      )}
    </div>
  );
}
