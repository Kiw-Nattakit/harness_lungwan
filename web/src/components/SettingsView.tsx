/**
 * SettingsView — AI provider configuration.
 *
 * Keys are write-only: the list only ever shows `apiKeyPreview`. Leaving the key
 * field blank while editing keeps the stored secret, so the browser never needs
 * to hold it.
 *
 * "Test & fetch models" calls the provider through the harness (real key stays
 * server-side) and fills the model list from its `/models` endpoint.
 */

import { useCallback, useEffect, useState } from "react";

import { Switch } from "./Switch";
import {
  deleteProvider,
  fetchProviders,
  saveProvider,
  testProvider,
  type ProviderType,
  type PublicProvider,
  type Published,
  type StorageStatus,
} from "../lib/providers";

type Draft = {
  id: string;
  label: string;
  type: ProviderType;
  baseUrl: string;
  apiKey: string;
  models: { id: string; name?: string }[];
  manual: string;
  contextWindow: string;
  maxTokens: string;
  supportsImages: boolean;
  enabled: boolean;
};

const BLANK: Draft = {
  id: "",
  label: "",
  type: "openai-completions",
  baseUrl: "",
  apiKey: "",
  models: [],
  manual: "",
  contextWindow: "",
  maxTokens: "",
  supportsImages: false,
  enabled: true,
};

type Preset = {
  id: string;
  label: string;
  type: ProviderType;
  baseUrl: string;
  contextWindow?: number;
  maxTokens?: number;
  supportsImages?: boolean;
};

const PRESETS: Preset[] = [
  {
    id: "deepseek",
    label: "DeepSeek",
    type: "openai-completions",
    baseUrl: "https://api.deepseek.com/v1",
    // pi's own catalogue reports a 1M window for the current DeepSeek models.
    contextWindow: 1_000_000,
    maxTokens: 8_192,
  },
  {
    id: "anthropic",
    label: "Anthropic",
    type: "anthropic-messages",
    baseUrl: "https://api.anthropic.com",
    contextWindow: 200_000,
    maxTokens: 16_384,
    supportsImages: true,
  },
  {
    id: "openai",
    label: "OpenAI",
    type: "openai-completions",
    baseUrl: "https://api.openai.com/v1",
    contextWindow: 128_000,
    supportsImages: true,
  },
  {
    id: "openrouter",
    label: "OpenRouter",
    type: "openai-completions",
    baseUrl: "https://openrouter.ai/api/v1",
    contextWindow: 128_000,
  },
  { id: "groq", label: "Groq", type: "openai-completions", baseUrl: "https://api.groq.com/openai/v1" },
  {
    id: "gemini",
    label: "Google Gemini",
    type: "openai-completions",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    contextWindow: 1_000_000,
    supportsImages: true,
  },
  {
    id: "ollama",
    label: "Ollama / LM Studio",
    type: "openai-completions",
    baseUrl: "http://host.docker.internal:11434/v1",
  },
];

export function SettingsView({ onClose }: { onClose: () => void }) {
  const [providers, setProviders] = useState<PublicProvider[]>([]);
  const [draft, setDraft] = useState<Draft>(BLANK);
  const [editing, setEditing] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [testInfo, setTestInfo] = useState<string | null>(null);
  const [published, setPublished] = useState<Published[]>([]);
  const [storage, setStorage] = useState<StorageStatus | null>(null);

  const reload = useCallback(async () => {
    try {
      const data = await fetchProviders();
      setProviders(data.providers);
      setStorage(data.storage);
      setError(null);
    } catch (err) {
      setError((err as Error).message);
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  const startNew = () => {
    setEditing(null);
    setDraft(BLANK);
    setTestInfo(null);
    setMessage(null);
  };

  const startEdit = (provider: PublicProvider) => {
    setEditing(provider.id);
    setTestInfo(null);
    setMessage(null);
    setDraft({
      id: provider.id,
      label: provider.label,
      type: provider.type,
      baseUrl: provider.baseUrl,
      apiKey: "",
      models: provider.models.map((m) => ({ id: m.id, ...(m.name ? { name: m.name } : {}) })),
      manual: "",
      contextWindow: provider.contextWindow ? String(provider.contextWindow) : "",
      maxTokens: provider.maxTokens ? String(provider.maxTokens) : "",
      supportsImages: Boolean(provider.supportsImages),
      enabled: provider.enabled,
    });
  };

  const applyPreset = (preset: Preset) => {
    setDraft((d) => ({
      ...d,
      id: d.id || preset.id,
      label: d.label || preset.label,
      type: preset.type,
      baseUrl: preset.baseUrl,
      contextWindow: d.contextWindow || (preset.contextWindow ? String(preset.contextWindow) : ""),
      maxTokens: d.maxTokens || (preset.maxTokens ? String(preset.maxTokens) : ""),
      supportsImages: d.supportsImages || Boolean(preset.supportsImages),
    }));
  };

  const runTest = async () => {
    setBusy(true);
    setError(null);
    setTestInfo(null);
    try {
      const result = await testProvider({
        id: editing ?? undefined,
        type: draft.type,
        baseUrl: draft.baseUrl,
        apiKey: draft.apiKey || undefined,
      });
      if (result.ok) {
        setDraft((d) => ({
          ...d,
          models: mergeModels(d.models, result.models),
        }));
        setTestInfo(`เชื่อมต่อได้ · พบ ${result.models.length} model`);
      } else {
        setError(result.message);
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const submit = async () => {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const manualModels = draft.manual
        .split(/[\n,]/)
        .map((s) => s.trim())
        .filter(Boolean)
        .map((id) => ({ id }));
      const result = await saveProvider({
        id: draft.id.trim().toLowerCase(),
        label: draft.label.trim() || draft.id.trim(),
        type: draft.type,
        baseUrl: draft.baseUrl.trim(),
        ...(draft.apiKey.trim() ? { apiKey: draft.apiKey.trim() } : {}),
        models: mergeModels(draft.models, manualModels),
        ...(draft.contextWindow ? { contextWindow: Number(draft.contextWindow) } : {}),
        ...(draft.maxTokens ? { maxTokens: Number(draft.maxTokens) } : {}),
        supportsImages: draft.supportsImages,
        enabled: draft.enabled,
      });
      setPublished(result.published);
      setMessage("บันทึกแล้ว — model พร้อมใช้ในแชท");
      setDraft(BLANK);
      setEditing(null);
      setTestInfo(null);
      await reload();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const remove = async (id: string) => {
    if (!window.confirm(`ลบ provider '${id}' ?`)) return;
    try {
      const result = await deleteProvider(id);
      setPublished(result);
      if (editing === id) startNew();
      await reload();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const toggle = async (provider: PublicProvider) => {
    try {
      const result = await saveProvider({
        id: provider.id,
        label: provider.label,
        type: provider.type,
        baseUrl: provider.baseUrl,
        models: provider.models,
        enabled: !provider.enabled,
      });
      setPublished(result.published);
      await reload();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  return (
    <div className="settings-backdrop" onClick={onClose}>
      <div className="settings" onClick={(e) => e.stopPropagation()}>
        <header className="settings-head">
          <div>
            <h2>AI Providers</h2>
            <p className="muted">
              key อยู่ที่เซิร์ฟเวอร์เท่านั้น — container จะได้แค่ token หลอกผ่าน proxy
            </p>
          </div>
          <button type="button" className="btn btn-icon" onClick={onClose} title="ปิด">
            ✕
          </button>
        </header>

        {storage && !storage.writable && (
          <div className="storage-warn" role="alert">
            <strong>config นี้จะหายเมื่อ restart</strong>
            <span>
              เขียนไฟล์ไม่ได้: <code>{storage.path}</code> — {storage.error}
            </span>
            <span>ต้อง mount volume ที่เขียนได้ที่ /data (ดู docs/AI-PROXY.md § Persistence)</span>
          </div>
        )}

        <div className="settings-body">
          <section className="settings-list">
            {providers.length === 0 && <p className="muted">ยังไม่มี provider — เพิ่มทางขวา</p>}
            {providers.map((provider) => (
              <div className={`prov ${provider.enabled ? "" : "prov-off"}`} key={provider.id}>
                <div className="prov-main">
                  <div className="prov-title">
                    <strong>{provider.label}</strong>
                    <span className="prov-id">{provider.id}</span>
                  </div>
                  <div className="prov-url">{provider.baseUrl}</div>
                  <div className="prov-meta">
                    <span className="prov-tag">{provider.type}</span>
                    <span className="prov-tag">{provider.models.length} model</span>
                    {provider.contextWindow ? (
                      <span className="prov-tag">
                        ctx {Math.round(provider.contextWindow / 1000)}k
                      </span>
                    ) : (
                      <span className="prov-tag prov-tag-warn" title="pi จะใช้ค่าเริ่มต้น 128k">
                        ctx 128k (default)
                      </span>
                    )}
                    <span className="prov-key">{provider.apiKeyPreview}</span>
                  </div>
                </div>
                <div className="prov-actions">
                  <button type="button" className="btn btn-xs btn-ghost" onClick={() => toggle(provider)}>
                    {provider.enabled ? "ปิด" : "เปิด"}
                  </button>
                  <button type="button" className="btn btn-xs btn-ghost" onClick={() => startEdit(provider)}>
                    แก้ไข
                  </button>
                  <button type="button" className="btn btn-xs btn-ghost danger" onClick={() => void remove(provider.id)}>
                    ลบ
                  </button>
                </div>
              </div>
            ))}
          </section>

          <section className="settings-form">
            <div className="form-head">
              <h3>{editing ? `แก้ไข ${editing}` : "เพิ่ม provider"}</h3>
              {editing && (
                <button type="button" className="btn btn-xs btn-ghost" onClick={startNew}>
                  + ใหม่
                </button>
              )}
            </div>

            {!editing && (
              <div className="presets">
                {PRESETS.map((preset) => (
                  <button
                    type="button"
                    key={preset.id}
                    className="preset"
                    onClick={() => applyPreset(preset)}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
            )}

            <label className="field">
              <span>id</span>
              <input
                value={draft.id}
                onChange={(e) => setDraft({ ...draft, id: e.target.value })}
                placeholder="anthropic"
                disabled={Boolean(editing)}
              />
            </label>

            <label className="field">
              <span>ชื่อที่แสดง</span>
              <input
                value={draft.label}
                onChange={(e) => setDraft({ ...draft, label: e.target.value })}
                placeholder="Anthropic"
              />
            </label>

            <label className="field">
              <span>ชนิด API</span>
              <select
                value={draft.type}
                onChange={(e) => setDraft({ ...draft, type: e.target.value as ProviderType })}
              >
                <option value="openai-completions">openai-completions (ส่วนใหญ่)</option>
                <option value="anthropic-messages">anthropic-messages</option>
              </select>
            </label>

            <label className="field">
              <span>baseUrl</span>
              <input
                value={draft.baseUrl}
                onChange={(e) => setDraft({ ...draft, baseUrl: e.target.value })}
                placeholder="https://api.openai.com/v1"
              />
            </label>

            <label className="field">
              <span>API key {editing && <em>(เว้นว่าง = ใช้ค่าเดิม)</em>}</span>
              <input
                type="password"
                value={draft.apiKey}
                onChange={(e) => setDraft({ ...draft, apiKey: e.target.value })}
                placeholder={editing ? "••••••••" : "sk-…"}
                autoComplete="new-password"
              />
            </label>

            <div className="field-pair">
              <label className="field">
                <span>context window (tokens)</span>
                <input
                  type="number"
                  min={1024}
                  step={1000}
                  value={draft.contextWindow}
                  onChange={(e) => setDraft({ ...draft, contextWindow: e.target.value })}
                  placeholder="1000000"
                />
                <em className="field-hint">
                  ว่าง = pi ใช้ 128,000 · มีผลกับ threshold ของ auto-compact และมิเตอร์บนหัวแชท
                </em>
              </label>
              <label className="field">
                <span>max output</span>
                <input
                  type="number"
                  min={256}
                  step={256}
                  value={draft.maxTokens}
                  onChange={(e) => setDraft({ ...draft, maxTokens: e.target.value })}
                  placeholder="8192"
                />
              </label>
            </div>

            <label className="field">
              <span>model เพิ่มเติม (บรรทัดละ 1)</span>
              <textarea
                rows={2}
                value={draft.manual}
                onChange={(e) => setDraft({ ...draft, manual: e.target.value })}
                placeholder="ถ้า endpoint ไม่รองรับ /models"
              />
            </label>

            <div className="field-row">
              <span className="muted">{draft.models.length} model</span>
              <button type="button" className="btn btn-xs" onClick={() => void runTest()} disabled={busy}>
                {busy ? "กำลังทดสอบ…" : "Test & ดึง model"}
              </button>
            </div>

            <Switch
              checked={draft.supportsImages}
              onChange={(next) => setDraft({ ...draft, supportsImages: next })}
              label="model รองรับรูปภาพ"
              title="เปิดเมื่อ provider นี้มี model ที่อ่านรูปได้ (Gemini / GPT / Claude)"
            />

            <Switch
              checked={draft.enabled}
              onChange={(next) => setDraft({ ...draft, enabled: next })}
              label="เปิดใช้งาน"
            />

            {published.length > 0 && (
              <div className="pub-list">
                {published.map((item) => (
                  <div key={item.target} className={item.error ? "pub pub-err" : "pub"}>
                    <span className="pub-target">{item.target}</span>
                    <span className="pub-detail">
                      {item.error ?? `${item.providerCount} provider → ${item.path}`}
                    </span>
                  </div>
                ))}
              </div>
            )}

            {testInfo && <p className="ok-msg">{testInfo}</p>}
            {message && <p className="ok-msg">{message}</p>}
            {error && <p className="err-msg">{error}</p>}

            <button
              type="button"
              className="btn btn-primary"
              onClick={() => void submit()}
              disabled={busy || !draft.id.trim() || !draft.baseUrl.trim()}
            >
              บันทึก
            </button>
          </section>
        </div>
      </div>
    </div>
  );
}

function mergeModels(
  a: { id: string; name?: string }[],
  b: { id: string; name?: string }[],
): { id: string; name?: string }[] {
  const out = new Map<string, { id: string; name?: string }>();
  for (const model of [...a, ...b]) {
    if (!model.id) continue;
    if (!out.has(model.id)) out.set(model.id, model);
  }
  return [...out.values()];
}
