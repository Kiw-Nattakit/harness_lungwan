/**
 * PolicyView — rules that apply to the AI already running in a container.
 *
 * Unlike Knowledge (`always` documents, baked into APPEND_SYSTEM.md at start-up),
 * policy is re-read by a small extension on **every turn**, so editing a rule
 * reaches the running agent on its next message. The dialog says so, because the
 * difference matters to the operator: no restart, no lost context.
 */

import { useCallback, useEffect, useMemo, useState } from "react";

import { RichText } from "./RichText";
import { Switch } from "./Switch";
import {
  deletePolicy,
  fetchPolicy,
  savePolicy,
  syncPolicy,
  type PolicyPublished,
  type PolicyRule,
  type PolicyStorage,
} from "../lib/policy";

type Draft = { id: string; title: string; content: string; enabled: boolean };

const BLANK: Draft = { id: "", title: "", content: "", enabled: true };

export function PolicyView({ onClose }: { onClose: () => void }) {
  const [rules, setRules] = useState<PolicyRule[]>([]);
  const [storage, setStorage] = useState<PolicyStorage | null>(null);
  const [maxRules, setMaxRules] = useState(32);
  const [draft, setDraft] = useState<Draft>(BLANK);
  const [editing, setEditing] = useState<string | null>(null);
  const [preview, setPreview] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [published, setPublished] = useState<PolicyPublished[]>([]);

  const reload = useCallback(async () => {
    try {
      const data = await fetchPolicy();
      setRules(data.rules);
      setStorage(data.storage);
      setMaxRules(data.maxRules);
    } catch (err) {
      setError((err as Error).message);
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  const dirty = useMemo(() => {
    if (!editing) return Boolean(draft.title.trim() || draft.content.trim());
    const rule = rules.find((entry) => entry.id === editing);
    if (!rule) return true;
    return (
      rule.title !== draft.title || rule.content !== draft.content || rule.enabled !== draft.enabled
    );
  }, [draft, editing, rules]);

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

  const startEdit = (rule: PolicyRule) => {
    setDraft({ id: rule.id, title: rule.title, content: rule.content, enabled: rule.enabled });
    setEditing(rule.id);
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
      const result = await savePolicy({
        ...(draft.id.trim() ? { id: draft.id.trim().toLowerCase() } : {}),
        title: draft.title.trim(),
        content: draft.content,
        enabled: draft.enabled,
      });
      setPublished(result.published);
      setEditing(result.rule.id);
      setDraft({
        id: result.rule.id,
        title: result.rule.title,
        content: result.rule.content,
        enabled: result.rule.enabled,
      });
      setMessage(
        result.restart
          ? "บันทึกแล้ว — เริ่มใช้ policy ครั้งแรก จึงเริ่ม chat process ใหม่ 1 ครั้ง (ประวัติยังอยู่)"
          : "บันทึกแล้ว — มีผลกับข้อความถัดไปของ AI ที่รันอยู่ทันที ไม่ต้อง restart",
      );
      await reload();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const remove = async (rule: PolicyRule) => {
    if (!window.confirm(`ลบกฎ '${rule.title}' ?`)) return;
    setBusy(true);
    setError(null);
    try {
      const result = await deletePolicy(rule.id);
      setPublished(result.published);
      if (editing === rule.id) startNew();
      setMessage(result.restart ? "ลบแล้ว — ไม่มี policy เหลือ จึงปิดส่วนขยายให้" : "ลบแล้ว");
      await reload();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const toggle = async (rule: PolicyRule) => {
    setBusy(true);
    setError(null);
    try {
      const result = await savePolicy({
        id: rule.id,
        title: rule.title,
        content: rule.content,
        enabled: !rule.enabled,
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
      setPublished(await syncPolicy());
      setMessage("sync แล้ว");
      await reload();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const activeCount = rules.filter((rule) => rule.enabled).length;

  return (
    <div className="settings-backdrop" onClick={requestClose}>
      <div className="settings kb" onClick={(e) => e.stopPropagation()}>
        <header className="settings-head">
          <div>
            <h2>Policy</h2>
            <p className="muted">
              กฎที่ AI ต้องทำตามทุกข้อความ — ฉีดเข้า system prompt ของ process ที่กำลังรัน
              ทุกเทิร์น จึงมีผลทันทีเมื่อแก้
            </p>
          </div>
          <button type="button" className="btn btn-icon" onClick={requestClose} title="ปิด">
            ✕
          </button>
        </header>

        {storage && !storage.writable && (
          <div className="storage-warn" role="alert">
            <strong>กฎจะหายเมื่อ restart</strong>
            <span>
              เขียนไฟล์ไม่ได้: <code>{storage.path}</code> — {storage.error}
            </span>
            <span>ต้อง mount volume ที่เขียนได้ที่ /data (ดู docs/POLICY.md)</span>
          </div>
        )}

        <div className="settings-body kb-body">
          <section className="settings-list">
            <div className="field-row kb-list-head">
              <span className="muted">
                {rules.length}/{maxRules} กฎ · ใช้งาน {activeCount}
              </span>
              <div className="kb-head-actions">
                <button
                  type="button"
                  className="btn btn-xs"
                  onClick={() => void resync()}
                  disabled={busy}
                  title="เขียนไฟล์ policy ลง container อีกครั้ง"
                >
                  Sync
                </button>
              </div>
            </div>

            {rules.length === 0 && (
              <p className="muted">
                ยังไม่มีกฎ — เพิ่มทางขวา เช่น "ห้ามลบไฟล์โดยไม่ถาม" หรือ "ตอบเป็นภาษาไทยเสมอ"
              </p>
            )}

            {rules.map((rule) => (
              <div
                className={`prov kb-item${rule.enabled ? "" : " prov-off"}${
                  editing === rule.id ? " kb-item-open" : ""
                }`}
                key={rule.id}
                role="button"
                tabIndex={0}
                onClick={() => startEdit(rule)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    startEdit(rule);
                  }
                }}
              >
                <div className="prov-main">
                  <div className="prov-title">
                    <strong>{rule.title}</strong>
                    <span className="prov-id">{rule.id}</span>
                  </div>
                  <div className="prov-meta">
                    <span className={`prov-tag${rule.enabled ? " prov-tag-live" : ""}`}>
                      {rule.enabled ? "live" : "ปิด"}
                    </span>
                    <span className="prov-tag">{rule.content.length} ตัวอักษร</span>
                  </div>
                </div>
                <div className="prov-actions">
                  <button
                    type="button"
                    className="btn btn-xs btn-ghost"
                    onClick={(e) => {
                      e.stopPropagation();
                      void toggle(rule);
                    }}
                    disabled={busy}
                  >
                    {rule.enabled ? "ปิด" : "เปิด"}
                  </button>
                  <button
                    type="button"
                    className="btn btn-xs btn-ghost danger"
                    onClick={(e) => {
                      e.stopPropagation();
                      void remove(rule);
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
              <h3>{editing ? `แก้ไข ${editing}` : "เพิ่มกฎ"}</h3>
              <div className="kb-head-actions">
                <button
                  type="button"
                  className="btn btn-xs btn-ghost"
                  onClick={() => setPreview((v) => !v)}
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
                placeholder="เช่น กฎความปลอดภัยของทีม"
              />
            </label>

            <label className="field">
              <span>
                id <em>(เว้นว่างให้สร้างให้)</em>
              </span>
              <input
                value={draft.id}
                onChange={(e) => setDraft({ ...draft, id: e.target.value })}
                placeholder="safety-rules"
                disabled={Boolean(editing)}
              />
            </label>

            <p className="field-hint">
              กฎจะอยู่ใน system prompt ทุกเทิร์น → เขียนให้สั้นและชัด (ยิ่งยาวยิ่งกิน
              token ทุกครั้ง) · ใช้ Knowledge สำหรับเอกสารยาวที่ให้อ่านเมื่อจำเป็น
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
                  rows={14}
                  value={draft.content}
                  onChange={(e) => setDraft({ ...draft, content: e.target.value })}
                  placeholder={"- ห้ามลบหรือเขียนทับไฟล์โดยไม่ถามก่อน\\n- ตอบเป็นภาษาไทยเสมอ\\n- ก่อน commit ให้รัน test"}
                />
              </label>
            )}

            <Switch
              checked={draft.enabled}
              onChange={(next) => setDraft({ ...draft, enabled: next })}
              label="เปิดใช้งาน (ฉีดเข้า prompt)"
            />

            {published.length > 0 && (
              <div className="pub-list">
                {published.map((item) => (
                  <div key={item.target} className={item.error ? "pub pub-err" : "pub"}>
                    <span className="pub-target">{item.target}</span>
                    <span className="pub-detail">
                      {item.error ?? `${item.ruleCount} rule → ${item.path}`}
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
