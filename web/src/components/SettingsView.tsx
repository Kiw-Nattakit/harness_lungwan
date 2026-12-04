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
  type ModelCost,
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
  models: { id: string; name?: string; cost?: ModelCost }[];
  manual: string;
  contextWindow: string;
  maxTokens: string;
  supportsImages: boolean;
  streamUsage: boolean;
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
  streamUsage: true,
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
      models: provider.models.map((m) => ({
        id: m.id,
        ...(m.name ? { name: m.name } : {}),
        ...(m.cost ? { cost: m.cost } : {}),
      })),
      manual: "",
      contextWindow: provider.contextWindow ? String(provider.contextWindow) : "",
      maxTokens: provider.maxTokens ? String(provider.maxTokens) : "",
      supportsImages: Boolean(provider.supportsImages),
      streamUsage: provider.streamUsage !== false,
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
        models: mergeModels(draft.models, manualModels).map(withCost),
        ...(draft.contextWindow ? { contextWindow: Number(draft.contextWindow) } : {}),
        ...(draft.maxTokens ? { maxTokens: Number(draft.maxTokens) } : {}),
        supportsImages: draft.supportsImages,
        streamUsage: draft.streamUsage,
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
        streamUsage: provider.streamUsage !== false,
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

            {draft.models.length > 0 && (
              <details className="price-block" open={false}>
                <summary>
                  ราคา (USD ต่อ 1M token) — เว้นว่าง = ใช้ราคากลางจาก OpenRouter
                </summary>
                <div className="price-grid price-head" aria-hidden>
                  <span>model</span>
                  <span>in</span>
                  <span>out</span>
                  <span>cache r</span>
                  <span>cache w</span>
                </div>
                {draft.models.map((model, index) => (
                  <div className="price-grid" key={model.id}>
                    <span className="price-id" title={model.id}>
                      {model.id}
                    </span>
                    {(["input", "output", "cacheRead", "cacheWrite"] as const).map((field) => (
                      <input
                        key={field}
                        type="number"
                        min={0}
                        step="0.01"
                        inputMode="decimal"
                        value={shownNumber(model.cost?.[field])}
                        placeholder="—"
                        onChange={(e) => {
                          const raw = e.target.value;
                          const models = [...draft.models];
                          const current = models[index];
                          if (!current) return;
                          // Keep a partial entry while typing; submit keeps it
                          // only when input and output are both numbers.
                          const cost: Record<string, number> = { ...(current.cost ?? {}) };
                          if (raw === "") delete cost[field];
                          else cost[field] = Number(raw);
                          models[index] = { ...current, cost: cost as ModelCost };
                          setDraft({ ...draft, models });
                        }}
                      />
                    ))}
                  </div>
                ))}
                <em className="field-hint">
                  model ที่ไม่อยู่ในแคตตาล็อก (หรือราคาไม่ตรงกับที่จ่ายจริง) ใส่ตรงนี้ได้เลย
                </em>
              </details>
            )}

            <Switch
              checked={draft.supportsImages}
              onChange={(next) => setDraft({ ...draft, supportsImages: next })}
              label="model รองรับรูปภาพ"
              title="เปิดเมื่อ provider นี้มี model ที่อ่านรูปได้ (Gemini / GPT / Claude)"
            />

            <Switch
              checked={draft.streamUsage}
              onChange={(next) => setDraft({ ...draft, streamUsage: next })}
              label="ขอ token usage ตอน stream"
              title="เพิ่ม stream_options.include_usage ให้ OpenAI-compatible — ปิดเฉพาะ provider ที่ไม่รับ field นี้ (จะเห็นแต่ token ไม่ได้)"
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
  a: { id: string; name?: string; cost?: ModelCost }[],
  b: { id: string; name?: string; cost?: ModelCost }[],
): { id: string; name?: string; cost?: ModelCost }[] {
  const out = new Map<string, { id: string; name?: string; cost?: ModelCost }>();
  for (const model of [...a, ...b]) {
    if (!model.id) continue;
    const current = out.get(model.id);
    // Keep whichever entry knows a manual price.
    if (!current || (!current.cost && model.cost)) out.set(model.id, model);
  }
  return [...out.values()];
}

/** A cost is only meaningful when both input and output prices are numbers. */
function withCost(model: { id: string; name?: string; cost?: ModelCost }): {
  id: string;
  name?: string;
  cost?: ModelCost;
} {
  const cost = model.cost;
  const input = Number(cost?.input);
  const output = Number(cost?.output);
  if (!Number.isFinite(input) || !Number.isFinite(output)) {
    return model.name ? { id: model.id, name: model.name } : { id: model.id };
  }
  const cacheRead = Number(cost?.cacheRead);
  const cacheWrite = Number(cost?.cacheWrite);
  return {
    id: model.id,
    ...(model.name ? { name: model.name } : {}),
    cost: {
      input,
      output,
      ...(Number.isFinite(cacheRead) && cacheRead >= 0 ? { cacheRead } : {}),
      ...(Number.isFinite(cacheWrite) && cacheWrite >= 0 ? { cacheWrite } : {}),
    },
  };
}

/** A number input needs "" for "empty", never "NaN". */
function shownNumber(value: unknown): string | number {
  return typeof value === "number" && Number.isFinite(value) ? value : "";
}
