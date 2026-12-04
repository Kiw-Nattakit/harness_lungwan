/**
 * KnowledgeView — the operator's documents for the AI.
 *
 * The store lives in the harness and is republished into each container as
 * pi-native resources (docs/KNOWLEDGE.md):
 *
 *   on-demand → `<agent-dir>/skills/kb-<id>/SKILL.md` — pi advertises the name
 *               and description, the model reads the body only when relevant.
 *   always    → a managed block in `<agent-dir>/APPEND_SYSTEM.md` — part of the
 *               system prompt of every chat.
 *
 * Saving restarts the container's chat process (pi reads both only at startup),
 * so the notice says the conversation survives while the process is replaced.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { RichText } from "./RichText";
import { Switch } from "./Switch";
import {
  deleteKnowledge,
  fetchKnowledge,
  saveKnowledge,
  syncKnowledge,
  uploadKnowledgeFile,
  type ApplyMode,
  type KnowledgeDoc,
  type KnowledgePublished,
  type KnowledgeStorage,
} from "../lib/knowledge";

type Draft = {
  id: string;
  title: string;
  description: string;
  content: string;
  tags: string;
  apply: ApplyMode;
  enabled: boolean;
  requireRead: boolean;
};

const BLANK: Draft = {
  id: "",
  title: "",
  description: "",
  content: "",
  tags: "",
  apply: "on-demand",
  enabled: true,
  requireRead: false,
};

function toDraft(doc: KnowledgeDoc): Draft {
  return {
    id: doc.id,
    title: doc.title,
    description: doc.description,
    content: doc.content,
    tags: doc.tags.join(", "),
    apply: doc.apply,
    enabled: doc.enabled,
    requireRead: doc.requireRead,
  };
}

export function KnowledgeView({ onClose }: { onClose: () => void }) {
  const [docs, setDocs] = useState<KnowledgeDoc[]>([]);
  const [storage, setStorage] = useState<KnowledgeStorage | null>(null);
  const [draft, setDraft] = useState<Draft>(BLANK);
  const [editing, setEditing] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  const [preview, setPreview] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [published, setPublished] = useState<KnowledgePublished[]>([]);
  const [uploading, setUploading] = useState(false);
  const [dragging, setDragging] = useState(false);
  const fileInput = useRef<HTMLInputElement | null>(null);

  const reload = useCallback(async () => {
    try {
      const data = await fetchKnowledge();
      setDocs(data.docs);
      setStorage(data.storage);
    } catch (err) {
      setError((err as Error).message);
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  /** Unsaved edits must not vanish on a stray Escape or backdrop click. */
  const dirty = useMemo(() => {
    if (!editing) return Boolean(draft.title.trim() || draft.content.trim());
    const doc = docs.find((d) => d.id === editing);
    if (!doc) return true;
    return JSON.stringify(toDraft(doc)) !== JSON.stringify(draft);
  }, [draft, editing, docs]);

  const requestClose = useCallback(() => {
    if (dirty && !window.confirm("ยังไม่ได้บันทึก — ปิดเลยไหม?")) return;
    onClose();
  }, [dirty, onClose]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") requestClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [requestClose]);

  const startNew = () => {
    setDraft(BLANK);
    setEditing(null);
    setPreview(false);
    setMessage(null);
    setError(null);
    setPublished([]);
  };

  const startEdit = (doc: KnowledgeDoc) => {
    setDraft(toDraft(doc));
    setEditing(doc.id);
    setPreview(false);
    setMessage(null);
    setError(null);
    setPublished([]);
  };

  const submit = async () => {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const result = await saveKnowledge({
        ...(draft.id.trim() ? { id: draft.id.trim().toLowerCase() } : {}),
        title: draft.title.trim(),
        description: draft.description.trim(),
        content: draft.content,
        tags: draft.tags
          .split(",")
          .map((t) => t.trim())
          .filter(Boolean),
        apply: draft.apply,
        enabled: draft.enabled,
        requireRead: draft.requireRead,
      });
      setPublished(result.published);
      setEditing(result.doc.id);
      setDraft(toDraft(result.doc));
      setMessage(
        "บันทึกแล้ว — แชทที่เปิดอยู่จะเริ่ม process ใหม่ (ประวัติการสนทนายังอยู่ครบ)",
      );
      await reload();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const remove = async (doc: KnowledgeDoc) => {
    if (!window.confirm(`ลบเอกสาร '${doc.title}' ?`)) return;
    setBusy(true);
    setError(null);
    try {
      setPublished(await deleteKnowledge(doc.id));
      if (editing === doc.id) startNew();
      await reload();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const toggle = async (doc: KnowledgeDoc) => {
    setBusy(true);
    setError(null);
    try {
      const result = await saveKnowledge({
        id: doc.id,
        title: doc.title,
        description: doc.description,
        content: doc.content,
        tags: doc.tags,
        apply: doc.apply,
        enabled: !doc.enabled,
        requireRead: doc.requireRead,
      });
      setPublished(result.published);
      await reload();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const resync = async () => {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      setPublished(await syncKnowledge());
      setMessage("sync แล้ว");
      await reload();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  /** Upload one or more text files; each becomes (or updates) a document. */
  const uploadFiles = async (list: File[] | FileList | null) => {
    const files = Array.from(list ?? []);
    if (files.length === 0) return;
    setUploading(true);
    setError(null);
    setMessage(null);
    const created: KnowledgeDoc[] = [];
    const failed: string[] = [];
    let lastPublished: KnowledgePublished[] = [];

    for (const file of files) {
      try {
        const result = await uploadKnowledgeFile(file);
        created.push(result.doc);
        lastPublished = result.published;
      } catch (err) {
        failed.push(`${file.name}: ${(err as Error).message}`);
      }
    }

    await reload();
    const last = created[created.length - 1];
    if (last) {
      // Open the last uploaded document so its apply mode / description can be
      // adjusted straight away.
      setDraft(toDraft(last));
      setEditing(last.id);
      setPreview(false);
      setPublished(lastPublished);
    }
    if (created.length > 0) {
      setMessage(
        `อัปโหลดแล้ว ${created.length} ไฟล์ — ตรวจวิธีใช้/คำอธิบายแล้วกดบันทึกอีกครั้งได้`,
      );
    }
    if (failed.length > 0) setError(failed.join(" · "));
    setUploading(false);
  };

  const shown = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return docs;
    return docs.filter((d) =>
      [d.title, d.id, d.description, ...d.tags].join(" ").toLowerCase().includes(q),
    );
  }, [docs, filter]);

  const skills = docs.filter((d) => d.enabled && d.apply === "on-demand").length;
  const always = docs.filter((d) => d.enabled && d.apply === "always").length;
  const required = docs.filter((d) => d.enabled && d.requireRead).length;

  return (
    <div className="settings-backdrop" onClick={requestClose}>
      <div
        className="settings kb"
        onClick={(e) => e.stopPropagation()}
        onDragOver={(e) => {
          if (!e.dataTransfer.types.includes("Files")) return;
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={(e) => {
          if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
          setDragging(false);
        }}
        onDrop={(e) => {
          if (!e.dataTransfer.types.includes("Files")) return;
          e.preventDefault();
          setDragging(false);
          void uploadFiles(e.dataTransfer.files);
        }}
      >
        <input
          ref={fileInput}
          type="file"
          multiple
          hidden
          accept=".md,.markdown,.mdx,.txt,.rst,.json,.yaml,.yml,.toml,.ini,.cfg,.conf,.csv,.sql,.ts,.tsx,.js,.jsx,.mjs,.cjs,.py,.go,.rb,.php,.java,.kt,.cs,.c,.h,.cpp,.hpp,.sh,.bash,.html,.css,.scss,.xml,.properties,.gradle,.env"
          onChange={(e) => {
            void uploadFiles(e.target.files);
            e.target.value = "";
          }}
        />
        {dragging && (
          <div className="kb-drop" aria-hidden>
            <span>วางไฟล์เพื่ออัปโหลด (ข้อความ / Markdown / โค้ด)</span>
          </div>
        )}
        <header className="settings-head">
          <div>
            <h2>Knowledge</h2>
            <p className="muted">
              เอกสารที่ให้ AI ยึดเป็นแนวทาง — เก็บที่เซิร์ฟเวอร์ แล้ว sync เข้า container
              เป็น skill / system prompt ของ pi
            </p>
          </div>
          <button type="button" className="btn btn-icon" onClick={requestClose} title="ปิด">
            ✕
          </button>
        </header>

        {storage && !storage.writable && (
          <div className="storage-warn" role="alert">
            <strong>เอกสารจะหายเมื่อ restart</strong>
            <span>
              เขียนไฟล์ไม่ได้: <code>{storage.path}</code> — {storage.error}
            </span>
            <span>ต้อง mount volume ที่เขียนได้ที่ /data (ดู docs/KNOWLEDGE.md § Storage)</span>
          </div>
        )}

        <div className="settings-body kb-body">
          <section className="settings-list">
            <div className="field-row kb-list-head">
              <span className="muted">
                {docs.length} เอกสาร · {skills} skill · {always} always-on
                {required > 0 ? ` · ${required} บังคับอ่าน` : ""}
              </span>
              <div className="kb-head-actions">
                <button
                  type="button"
                  className="btn btn-xs"
                  onClick={() => fileInput.current?.click()}
                  disabled={uploading || busy}
                  title="อัปโหลดไฟล์ข้อความ/Markdown/โค้ด เป็นเอกสาร"
                >
                  {uploading ? "กำลังอัปโหลด…" : "📎 อัปโหลด"}
                </button>
                <button
                  type="button"
                  className="btn btn-xs"
                  onClick={() => void resync()}
                  disabled={busy}
                  title="เขียนลง container อีกครั้ง (เช่นหลังเปิด container ใหม่)"
                >
                  Sync
                </button>
              </div>
            </div>

            {docs.length > 3 && (
              <input
                className="filter kb-filter"
                placeholder="ค้นหาเอกสาร…"
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
              />
            )}

            {docs.length === 0 && (
              <p className="muted">
                ยังไม่มีเอกสาร — เพิ่มทางขวาได้เลย เช่นข้อตกลงการเขียนโค้ดของทีม
              </p>
            )}

            {shown.map((doc) => (
              <div
                className={`prov kb-item${doc.enabled ? "" : " prov-off"}${
                  editing === doc.id ? " kb-item-open" : ""
                }`}
                key={doc.id}
                role="button"
                tabIndex={0}
                onClick={() => startEdit(doc)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    startEdit(doc);
                  }
                }}
              >
                <div className="prov-main">
                  <div className="prov-title">
                    <strong>{doc.title}</strong>
                    <span className="prov-id">{doc.id}</span>
                  </div>
                  <div className="prov-meta">
                    <span className={`prov-tag${doc.apply === "always" ? " prov-tag-warn" : ""}`}>
                      {doc.apply === "always" ? "always-on" : "on-demand"}
                    </span>
                    {doc.requireRead && (
                      <span className="prov-tag prov-tag-lock" title="ต้องอ่านก่อนแก้ไฟล์/รันคำสั่ง">
                        อ่านก่อน
                      </span>
                    )}
                    {doc.tags.map((tag) => (
                      <span className="prov-tag" key={tag}>
                        {tag}
                      </span>
                    ))}
                  </div>
                </div>
                <div className="prov-actions">
                  <button
                    type="button"
                    className="btn btn-xs btn-ghost"
                    onClick={(e) => {
                      e.stopPropagation();
                      void toggle(doc);
                    }}
                    disabled={busy}
                  >
                    {doc.enabled ? "ปิด" : "เปิด"}
                  </button>
                  <button
                    type="button"
                    className="btn btn-xs btn-ghost danger"
                    onClick={(e) => {
                      e.stopPropagation();
                      void remove(doc);
                    }}
                    disabled={busy}
                  >
                    ลบ
                  </button>
                </div>
              </div>
            ))}
          </section>

          <section className="settings-form">
            <div className="form-head">
              <h3>{editing ? `แก้ไข ${editing}` : "เพิ่มเอกสาร"}</h3>
              <div className="kb-head-actions">
                <button
                  type="button"
                  className="btn btn-xs btn-ghost"
                  onClick={() => setPreview((v) => !v)}
                  title="สลับดูตัวอย่างที่ render แล้ว"
                >
                  {preview ? "เขียน" : "ตัวอย่าง"}
                </button>
                {editing && (
                  <button type="button" className="btn btn-xs btn-ghost" onClick={startNew}>
                    + ใหม่
                  </button>
                )}
              </div>
            </div>

            <label className="field">
              <span>หัวข้อ</span>
              <input
                value={draft.title}
                onChange={(e) => setDraft({ ...draft, title: e.target.value })}
                placeholder="เช่น ข้อตกลงการเขียนโค้ดของทีม"
              />
            </label>

            <label className="field">
              <span>
                id <em>(ชื่อไฟล์/skill — เว้นว่างให้สร้างให้)</em>
              </span>
              <input
                value={draft.id}
                onChange={(e) => setDraft({ ...draft, id: e.target.value })}
                placeholder="team-coding-rules"
                disabled={Boolean(editing)}
              />
              <em className="field-hint">
                ตัวพิมพ์เล็ก a-z, 0-9, ขีดกลาง · ใช้เป็นชื่อ skill <code>kb-{"<id>"}</code>
              </em>
            </label>

            <label className="field">
              <span>
                คำอธิบายให้ AI รู้ว่าเมื่อไรควรอ่าน <em>(on-demand ใช้ค่านี้ตัดสิน)</em>
              </span>
              <input
                value={draft.description}
                onChange={(e) => setDraft({ ...draft, description: e.target.value })}
                placeholder="ใช้เมื่อเขียนหรือรีวิวโค้ดในโปรเจกต์นี้"
              />
              <em className="field-hint">
                เขียนทั้ง “ทำอะไร” และ “ใช้เมื่อไร” · เว้นว่าง = ดึงบรรทัดแรกของเนื้อหา
              </em>
            </label>

            <div className="field-pair">
              <label className="field">
                <span>วิธีใช้</span>
                <select
                  value={draft.apply}
                  onChange={(e) => setDraft({ ...draft, apply: e.target.value as ApplyMode })}
                >
                  <option value="on-demand">on-demand (skill — ประหยัด context)</option>
                  <option value="always">always-on (system prompt ทุกแชท)</option>
                </select>
              </label>
              <label className="field">
                <span>แท็ก <em>(คั่นด้วย ,)</em></span>
                <input
                  value={draft.tags}
                  onChange={(e) => setDraft({ ...draft, tags: e.target.value })}
                  placeholder="backend, sql"
                />
              </label>
            </div>

            <p className="field-hint">
              {draft.apply === "always"
                ? "จะถูกใส่ใน <agent dir>/APPEND_SYSTEM.md (ช่วงที่ harness จัดการ) — ทุกแชทเห็นทันที แต่กิน context ทุกครั้ง"
                : `จะถูกเขียนเป็น <agent dir>/skills/kb-${draft.id.trim().toLowerCase() || "<id>"}/SKILL.md — pi โฆษณาแค่ชื่อกับคำอธิบาย แล้วโหลดเนื้อหาเมื่อจำเป็น`}
            </p>

            {preview ? (
              <div className="kb-preview thin-scroll">
                {draft.content.trim() ? (
                  <RichText text={draft.content} />
                ) : (
                  <p className="muted">ยังไม่มีเนื้อหา</p>
                )}
              </div>
            ) : (
              <label className="field">
                <span>เนื้อหา (Markdown)</span>
                <textarea
                  className="kb-content"
                  rows={16}
                  value={draft.content}
                  onChange={(e) => setDraft({ ...draft, content: e.target.value })}
                  placeholder={"## กติกาทีม\\n\\n- ใช้ TypeScript strict\\n- ห้าม commit ตรงเข้า main"}
                />
                <em className="field-hint">
                  ลากไฟล์มาวางในหน้าต่างนี้ได้ · ไฟล์ .md รองรับ frontmatter:
                  {" "}
                  <code>description:</code>, <code>apply: always</code>,{" "}
                  <code>require-read: true</code>
                </em>
              </label>
            )}

            <Switch
              checked={draft.enabled}
              onChange={(next) => setDraft({ ...draft, enabled: next })}
              label="เปิดใช้งาน (sync เข้า container)"
            />

            <Switch
              checked={draft.requireRead && draft.apply === "on-demand"}
              onChange={(next) =>
                setDraft({ ...draft, requireRead: next, apply: next ? "on-demand" : draft.apply })
              }
              disabled={draft.apply === "always"}
              label="บังคับอ่านก่อนลงมือทำ"
              title="pi จะถูกบล็อกไม่ให้ write/edit/รัน bash จนกว่าจะอ่านเอกสารนี้ (ใช้ได้กับ on-demand)"
            />
            <p className="field-hint">
              {draft.apply === "always"
                ? "always-on อยู่ใน system prompt ทุกแชทอยู่แล้ว จึงไม่ต้องบังคับอ่าน"
                : "เปิดแล้ว agent จะแก้ไฟล์/รันคำสั่งไม่ได้จนกว่าจะอ่าน SKILL.md ของเอกสารนี้ก่อน"}
            </p>

            {published.length > 0 && (
              <div className="pub-list">
                {published.map((item) => (
                  <div key={item.target} className={item.error ? "pub pub-err" : "pub"}>
                    <span className="pub-target">{item.target}</span>
                    <span className="pub-detail">
                      {item.error ??
                        `${item.skillCount} skill · ${item.alwaysCount} always-on · ${item.requiredCount} read-first → ${item.path}`}
                    </span>
                  </div>
                ))}
              </div>
            )}

            {message && <p className="ok-msg">{message}</p>}
            {error && <p className="err-msg">{error}</p>}

            <button
              type="button"
              className="btn btn-primary"
              onClick={() => void submit()}
              disabled={busy || !draft.title.trim() || !draft.content.trim()}
            >
              {busy ? "กำลังบันทึก…" : "บันทึก"}
            </button>
          </section>
        </div>
      </div>
    </div>
  );
}
