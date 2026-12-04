/**
 * WorkspacesView — create/list/remove the containers the console owns.
 *
 * Each workspace is a fresh container from a server-side template plus its own
 * data volume, so "new project" is one click instead of a manual compose file.
 * The name is namespaced (`harness-ws-*`) and that prefix is the only thing the
 * socket proxy lets the harness create (docs/WORKSPACES.md).
 */

import { useCallback, useEffect, useState } from "react";

import {
  createWorkspace,
  deleteWorkspace,
  fetchWorkspaces,
  startWorkspace,
  stopWorkspace,
  type WorkspaceListing,
  type WorkspaceRow,
} from "../lib/workspaces";

type Props = {
  onClose: () => void;
  /** Open the chat for a freshly created/existing workspace. */
  onOpen: (name: string) => void;
};

export function WorkspacesView({ onClose, onOpen }: Props) {
  const [listing, setListing] = useState<WorkspaceListing | null>(null);
  const [name, setName] = useState("");
  const [template, setTemplate] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [previewTarget, setPreviewTarget] = useState("");
  const [previewPort, setPreviewPort] = useState("3000");
  const [previewNote, setPreviewNote] = useState<string | null>(null);

  const reload = useCallback(async () => {
    try {
      const next = await fetchWorkspaces();
      setListing(next);
      setTemplate((current) => current || next.templates[0]?.id || "");
      setError(null);
    } catch (err) {
      setError((err as Error).message);
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const run = async (label: string, fn: () => Promise<void>) => {
    setBusy(label);
    setError(null);
    setMessage(null);
    try {
      await fn();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(null);
      await reload();
    }
  };

  const create = () =>
    run("create", async () => {
      const created = await createWorkspace({ name: name.trim().toLowerCase(), template });
      setName("");
      setMessage(
        created.running
          ? `สร้าง '${created.workspace.container}' แล้ว — พร้อมคุย`
          : `สร้าง '${created.workspace.container}' แล้ว แต่ยังไม่ running (ดู log)`,
      );
    });

  const remove = (ws: WorkspaceRow, purge: boolean) =>
    run(`delete:${ws.name}`, async () => {
      const question = purge
        ? `ลบ '${ws.name}' และข้อมูลทั้งหมดใน volume? (กู้คืนไม่ได้)`
        : `ลบ container '${ws.name}'? (ข้อมูลใน volume ยังอยู่)`;
      if (!window.confirm(question)) return;
      await deleteWorkspace(ws.name, purge);
      setMessage(purge ? `ลบ '${ws.name}' + ข้อมูลแล้ว` : `ลบ container '${ws.name}' แล้ว`);
    });

  const selected = listing?.templates.find((t) => t.id === template);

  /**
   * Host mode keeps the app's own paths and websockets intact; path mode works
   * behind any proxy (Tailscale, public) because everything is rewritten.
   * https consoles cannot use a `*.localhost` subdomain without mixed content.
   */
  const openPreview = (mode: "host" | "path") => {
    const port = Number(previewPort);
    const target = previewTarget || listing?.workspaces[0]?.container || "";
    if (!listing?.preview.enabled) {
      setPreviewNote("ปิดอยู่ (PREVIEW=0)");
      return;
    }
    if (!target || !Number.isInteger(port) || port < 1 || port > 65535) {
      setPreviewNote("เลือก workspace และใส่พอร์ตให้ถูกต้อง");
      return;
    }
    if (mode === "host") {
      if (window.location.protocol !== "http:") {
        setPreviewNote("Host mode ใช้ได้เฉพาะเมื่อเปิด console ด้วย http (ไม่งั้นเบราว์เซอร์บล็อก mixed content) — ใช้ Path mode");
        return;
      }
      const consolePort = window.location.port || "80";
      window.open(
        `http://${target}-${port}.${listing.preview.domain}:${consolePort}/`,
        "_blank",
        "noopener",
      );
      return;
    }
    window.open(`${window.location.origin}${listing.preview.pathPrefix}${target}/${port}/`, "_blank", "noopener");
  };

  return (
    <div className="settings-backdrop" onClick={onClose}>
      <div className="settings kb" onClick={(e) => e.stopPropagation()}>
        <header className="settings-head">
          <div>
            <h2>Workspaces</h2>
            <p className="muted">
              container ที่สร้างจากเว็บนี้ — image มาจาก template ฝั่งเซิร์ฟเวอร์ และชื่อขึ้นต้น
              <code> harness-ws- </code>เสมอ
            </p>
          </div>
          <button type="button" className="btn btn-icon" onClick={onClose} title="ปิด">
            ✕
          </button>
        </header>

        <div className="settings-body kb-body">
          <section className="settings-list">
            <div className="field-row kb-list-head">
              <span className="muted">
                {listing ? `${listing.workspaces.length}/${listing.max} workspace` : "กำลังโหลด…"}
              </span>
              <button
                type="button"
                className="btn btn-xs"
                onClick={() => void reload()}
                disabled={Boolean(busy)}
              >
                ↻
              </button>
            </div>

            {listing?.workspaces.length === 0 && (
              <p className="muted">ยังไม่มี workspace — สร้างทางขวา</p>
            )}

            {listing?.workspaces.map((ws) => (
              <div className={`prov${ws.running ? "" : " prov-off"}`} key={ws.name}>
                <div className="prov-main">
                  <div className="prov-title">
                    <strong>{ws.name}</strong>
                    <span className="prov-id">{ws.container}</span>
                  </div>
                  <div className="prov-meta">
                    <span className={`prov-tag${ws.running ? " prov-tag-live" : ""}`}>
                      {ws.running ? "running" : "stopped"}
                    </span>
                    <span className="prov-tag">{ws.image}</span>
                    <span className="prov-tag">{ws.template}</span>
                  </div>
                  {ws.error && <div className="prov-url us-err">{ws.error}</div>}
                </div>
                <div className="prov-actions">
                  <button
                    type="button"
                    className="btn btn-xs btn-ghost"
                    onClick={() => {
                      onOpen(ws.container);
                      onClose();
                    }}
                    disabled={!ws.running}
                  >
                    เปิดแชท
                  </button>
                  {ws.running ? (
                    <button
                      type="button"
                      className="btn btn-xs btn-ghost"
                      onClick={() => void run(`stop:${ws.name}`, () => stopWorkspace(ws.name))}
                      disabled={Boolean(busy)}
                    >
                      stop
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="btn btn-xs btn-ghost"
                      onClick={() => void run(`start:${ws.name}`, () => startWorkspace(ws.name))}
                      disabled={Boolean(busy)}
                    >
                      start
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn btn-xs btn-ghost danger"
                    onClick={() => void remove(ws, false)}
                    disabled={Boolean(busy)}
                  >
                    ลบ
                  </button>
                  <button
                    type="button"
                    className="btn btn-xs btn-ghost danger"
                    onClick={() => void remove(ws, true)}
                    disabled={Boolean(busy)}
                    title="ลบ container + volume ข้อมูล"
                  >
                    ลบ+ข้อมูล
                  </button>
                </div>
              </div>
            ))}
          </section>

          <section className="settings-form">
            <div className="form-head">
              <h3>สร้าง workspace</h3>
            </div>

            <label className="field">
              <span>ชื่อ (a-z, 0-9, - · ไม่เกิน 30 ตัว)</span>
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="demo"
                onKeyDown={(e) => {
                  if (e.key === "Enter" && name.trim() && !busy) void create();
                }}
              />
              <em className="field-hint">
                container จริงคือ <code>harness-ws-{name.trim().toLowerCase() || "<name>"}</code>
              </em>
            </label>

            <label className="field">
              <span>template (image + สเปกเครื่อง)</span>
              <select value={template} onChange={(e) => setTemplate(e.target.value)}>
                {listing?.templates.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.label} — {item.image}
                  </option>
                ))}
              </select>
            </label>

            {selected && (
              <div className="prov-meta">
                <span className="prov-tag">{selected.cpus} CPU</span>
                <span className="prov-tag">{selected.memoryMb} MB</span>
                <span className="prov-tag">{selected.pidsLimit} pids</span>
                {selected.description && <span className="prov-tag">{selected.description}</span>}
              </div>
            )}

            <p className="field-hint">
              ทุก workspace ได้ volume ใหม่ที่ <code>/workspace</code> · ไม่ privileged · drop caps ·
              ต่อ network <code>{listing?.network ?? "harness-net"}</code> (เพื่อเรียก AI proxy)
            </p>

            {message && <p className="ok-msg">{message}</p>}
            {error && <p className="err-msg">{error}</p>}

            <button
              type="button"
              className="btn btn-primary"
              onClick={() => void create()}
              disabled={Boolean(busy) || !name.trim() || !template}
            >
              {busy === "create" ? "กำลังสร้าง…" : "สร้าง workspace"}
            </button>

            <p className="us-foot">
              ต้องมี image ที่มี <code>pi</code> + git อยู่แล้ว (เช่นเดียวกับ container เป้าหมายเดิม)
              · ตั้งชื่อ image เริ่มต้นด้วย <code>WORKSPACE_IMAGE</code>
            </p>

            <div className="form-head" style={{ marginTop: 18 }}>
              <h3>Preview (ดูเว็บที่รันใน workspace)</h3>
            </div>

            <div className="field-pair">
              <label className="field">
                <span>workspace</span>
                <select
                  value={previewTarget}
                  onChange={(e) => setPreviewTarget(e.target.value)}
                >
                  {listing?.workspaces.map((ws) => (
                    <option key={ws.container} value={ws.container}>
                      {ws.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span>พอร์ต</span>
                <input
                  type="number"
                  min={1}
                  max={65535}
                  value={previewPort}
                  onChange={(e) => setPreviewPort(e.target.value)}
                  placeholder="3000"
                />
              </label>
            </div>

            <p className="field-hint">
              ให้ AI รัน dev server แบบผูก <code>0.0.0.0</code> (ไม่ใช่ 127.0.0.1) ใน workspace
              · Host mode = ตรงที่สุด (websocket/HMR ใช้ได้) · Path mode = ใช้ได้ทุกทาง แต่บางแอปเพี้ยน
            </p>

            <div className="kb-head-actions">
              <button
                type="button"
                className="btn btn-xs"
                onClick={() => openPreview("host")}
                disabled={!listing?.workspaces.length}
              >
                เปิด (Host)
              </button>
              <button
                type="button"
                className="btn btn-xs"
                onClick={() => openPreview("path")}
                disabled={!listing?.workspaces.length}
              >
                เปิด (Path)
              </button>
            </div>

            {previewNote && <p className="err-msg">{previewNote}</p>}
          </section>
        </div>
      </div>
    </div>
  );
}
