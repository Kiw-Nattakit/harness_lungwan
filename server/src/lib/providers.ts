/**
 * AI provider store — the ONLY place real API keys live.
 *
 * Threat model (docs/AI-PROXY.md):
 *
 *   The agent inside a target container has a bash tool. Anything placed in its
 *   environment or filesystem is therefore readable by the model, logged into
 *   session JSONL (which is bind-mounted to the host), and exfiltratable via
 *   prompt injection. So real keys never leave this process: the container only
 *   ever receives a placeholder token that is worthless outside the proxy.
 *
 * Storage: one JSON file, mode 0600, outside the repo (default /data/providers.json
 * on a named volume). Never returned to the browser — GET responses are masked.
 */

import { randomBytes } from "node:crypto";
import {
  chmodSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname } from "node:path";

import type { ModelPrice } from "./usage.ts";

/** pi's `api` field values that this proxy can forward. */
export type ProviderType = "openai-completions" | "anthropic-messages";

export type ProviderModel = {
  id: string;
  name?: string;
  contextWindow?: number;
  maxTokens?: number;
  reasoning?: boolean;
  input?: ("text" | "image")[];
  /**
   * Optional manual price override (USD per million tokens). When absent the
   * report uses the OpenRouter catalogue (docs/USAGE.md § Pricing).
   */
  cost?: ModelPrice;
};

export type Provider = {
  /** Slug. Also the path segment in /api/ai/:id. */
  id: string;
  label: string;
  type: ProviderType;
  /** Upstream base — origin plus an optional path prefix such as /api/v1. */
  baseUrl: string;
  /** REAL key. Never serialised to the client. */
  apiKey: string;
  models: ProviderModel[];
  /**
   * Defaults applied to every model of this provider. Without them pi falls back
   * to 128k context / 16k output, which is wrong for e.g. DeepSeek (1M) and makes
   * compaction trigger far too early.
   */
  contextWindow?: number;
  maxTokens?: number;
  /** Whether the models of this provider accept image input. */
  supportsImages?: boolean;
  /**
   * Add `stream_options.include_usage` to streaming requests. Default true;
   * turn it off for a provider that rejects unknown request fields (its streams
   * then report tokens as unknown instead of numbers).
   */
  streamUsage?: boolean;
  enabled: boolean;
};

export type Store = {
  version: 1;
  providers: Provider[];
  /** target container name → placeholder token used by models.json. */
  tokens: Record<string, string>;
};

export class ProviderError extends Error {
  code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "ProviderError";
    this.code = code;
  }
}

const ID_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;
const MAX_PROVIDERS = 24;
const MAX_MODELS = 200;

/** Prefix used when the provider is exposed to pi inside the container. */
export const PI_PROVIDER_PREFIX = "hx-";

export function providersFile(): string {
  return process.env.PROVIDERS_FILE ?? "/data/providers.json";
}

/** Base URL a container uses to reach this proxy (see docs/AI-PROXY.md). */
export function proxyBaseUrl(): string {
  return (process.env.AI_PROXY_BASE_URL ?? "http://harness-web:2001").replace(/\/+$/, "");
}

// ── Read / write ───────────────────────────────────────────────────────

let cache: { mtimeMs: number; store: Store } | null = null;

const EMPTY: Store = { version: 1, providers: [], tokens: {} };

function warnOnce(message: string): void {
  if (!warned.has(message)) {
    warned.add(message);
    console.warn(`[providers] ${message}`);
  }
}
const warned = new Set<string>();

/**
 * Load the store. A missing file is normal (fresh install). An unreadable or
 * unwritable location falls back to memory so the harness still boots — but it
 * says so loudly, because keys will not survive a restart.
 */
export function readStore(): Store {
  const file = providersFile();
  try {
    const stat = statSync(file);
    if (cache && cache.mtimeMs === stat.mtimeMs) return cache.store;
    const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
    const store = normalizeStore(parsed);
    cache = { mtimeMs: stat.mtimeMs, store };
    return store;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== "ENOENT") {
      warnOnce(`cannot read ${file}: ${(err as Error).message} — using in-memory config`);
    }
    return cache?.store ?? { ...EMPTY };
  }
}

export function writeStore(store: Store): void {
  const file = providersFile();
  try {
    mkdirSync(dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(store, null, 2)}\n`, { mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, file);
    cache = { mtimeMs: statSync(file).mtimeMs, store };
  } catch (err) {
    // Read-only container without a volume: keep working in memory.
    warnOnce(
      `CANNOT PERSIST AI provider config to ${file}: ${(err as Error).message}\n` +
        `        → changes are IN MEMORY ONLY and will be LOST on restart.\n` +
        `        → the harness container must own a writable directory there ` +
        `(see docs/AI-PROXY.md § Persistence).`,
    );
    cache = { mtimeMs: 0, store };
  }
}

function normalizeStore(raw: unknown): Store {
  const obj = (raw ?? {}) as Partial<Store>;
  const providers = Array.isArray(obj.providers)
    ? obj.providers.filter((p): p is Provider => Boolean(p) && typeof p === "object")
    : [];
  const tokens =
    obj.tokens && typeof obj.tokens === "object" && !Array.isArray(obj.tokens)
      ? (obj.tokens as Record<string, string>)
      : {};
  return { version: 1, providers, tokens };
}

/**
 * Can the config actually be persisted?
 *
 * This matters more than it looks: if /data is not writable (root-owned volume,
 * or no volume at all) every save silently degrades to in-memory and the
 * operator loses the config on the next restart. The UI shows a warning based on
 * this, and the server logs it at boot.
 */
export type StorageStatus = { path: string; writable: boolean; error: string | null };

export function storageStatus(): StorageStatus {
  const path = providersFile();
  try {
    mkdirSync(dirname(path), { recursive: true });
    const probe = `${path}.probe`;
    writeFileSync(probe, "", { mode: 0o600 });
    rmSync(probe, { force: true });
    return { path, writable: true, error: null };
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    const hint =
      code === "EACCES" || code === "EPERM"
        ? "the directory exists but is not owned by this user — a root-owned volume is the usual cause"
        : code === "EROFS"
          ? "the filesystem is read-only — mount a writable volume at /data"
          : (err as Error).message;
    return { path, writable: false, error: hint };
  }
}

// ── Validation ─────────────────────────────────────────────────────────

export function validateProviderInput(raw: unknown): Provider {
  if (!raw || typeof raw !== "object") {
    throw new ProviderError("BAD_PROVIDER", "provider must be an object");
  }
  const input = raw as Record<string, unknown>;

  const id = typeof input.id === "string" ? input.id.trim().toLowerCase() : "";
  if (!ID_RE.test(id)) {
    throw new ProviderError("BAD_PROVIDER_ID", "id must match ^[a-z0-9][a-z0-9-]{0,31}$");
  }

  const label = typeof input.label === "string" && input.label.trim() ? input.label.trim() : id;
  if (label.length > 60) throw new ProviderError("BAD_PROVIDER", "label is too long");

  const type = input.type;
  if (type !== "openai-completions" && type !== "anthropic-messages") {
    throw new ProviderError(
      "BAD_PROVIDER_TYPE",
      "type must be 'openai-completions' or 'anthropic-messages'",
    );
  }

  const baseUrl = validateBaseUrl(input.baseUrl);

  const apiKey = typeof input.apiKey === "string" ? input.apiKey.trim() : "";
  if (!apiKey) throw new ProviderError("BAD_API_KEY", "apiKey is required");
  if (apiKey.length > 4096) throw new ProviderError("BAD_API_KEY", "apiKey is too long");
  if (/[\r\n]/.test(apiKey)) throw new ProviderError("BAD_API_KEY", "apiKey must be one line");

  const models = validateModels(input.models);
  const enabled = input.enabled === undefined ? true : Boolean(input.enabled);

  const provider: Provider = { id, label, type, baseUrl, apiKey, models, enabled };
  const contextWindow = clampPositive(input.contextWindow, 1024, 8_000_000);
  if (contextWindow !== null) provider.contextWindow = contextWindow;
  const maxTokens = clampPositive(input.maxTokens, 256, 1_000_000);
  if (maxTokens !== null) provider.maxTokens = maxTokens;
  if (input.supportsImages === true) provider.supportsImages = true;
  if (input.streamUsage === false) provider.streamUsage = false;
  return provider;
}

function clampPositive(raw: unknown, min: number, max: number): number | null {
  if (raw === undefined || raw === null || raw === "") return null;
  const value = Number(raw);
  if (!Number.isFinite(value)) return null;
  return Math.min(max, Math.max(min, Math.trunc(value)));
}

export function validateBaseUrl(raw: unknown): string {
  const value = typeof raw === "string" ? raw.trim() : "";
  if (!value) throw new ProviderError("BAD_BASE_URL", "baseUrl is required");
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new ProviderError("BAD_BASE_URL", "baseUrl must be an absolute URL");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new ProviderError("BAD_BASE_URL", "baseUrl must be http or https");
  }
  if (url.username || url.password) {
    throw new ProviderError("BAD_BASE_URL", "baseUrl must not embed credentials");
  }
  return value.replace(/\/+$/, "");
}

function validateModels(raw: unknown): ProviderModel[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw new ProviderError("BAD_MODELS", "models must be an array");
  if (raw.length > MAX_MODELS) throw new ProviderError("BAD_MODELS", "too many models");

  const out: ProviderModel[] = [];
  for (const entry of raw) {
    const model = (typeof entry === "string" ? { id: entry } : entry) as Record<string, unknown>;
    const id = typeof model?.id === "string" ? model.id.trim() : "";
    if (!id || id.length > 200) continue;
    if (out.some((m) => m.id === id)) continue;
    const item: ProviderModel = { id };
    if (typeof model.name === "string" && model.name.trim()) item.name = model.name.trim();
    if (Number.isFinite(model.contextWindow)) item.contextWindow = Number(model.contextWindow);
    if (Number.isFinite(model.maxTokens)) item.maxTokens = Number(model.maxTokens);
    if (model.reasoning === true) item.reasoning = true;
    const cost = validateCost(model.cost);
    if (cost) item.cost = cost;
    if (Array.isArray(model.input)) {
      const input = model.input.filter((v): v is "text" | "image" => v === "text" || v === "image");
      if (input.length > 0) item.input = input;
    }
    out.push(item);
  }
  return out;
}

/**
 * A partial cost object is fine (cache prices default to the input rate), but a
 * cost with no input or output price is meaningless and is dropped.
 */
function validateCost(raw: unknown): ModelPrice | null {
  if (!raw || typeof raw !== "object") return null;
  const input = Number((raw as Record<string, unknown>).input);
  const output = Number((raw as Record<string, unknown>).output);
  if (!Number.isFinite(input) || !Number.isFinite(output)) return null;
  if (input < 0 || output < 0) return null;
  const price: ModelPrice = { input, output };
  const cacheRead = Number((raw as Record<string, unknown>).cacheRead);
  const cacheWrite = Number((raw as Record<string, unknown>).cacheWrite);
  if (Number.isFinite(cacheRead) && cacheRead >= 0) price.cacheRead = cacheRead;
  if (Number.isFinite(cacheWrite) && cacheWrite >= 0) price.cacheWrite = cacheWrite;
  return price;
}

// ── CRUD ───────────────────────────────────────────────────────────────

export function listProviders(): Provider[] {
  return readStore().providers;
}

export function getProvider(id: string): Provider | undefined {
  return readStore().providers.find((p) => p.id === id);
}

export function upsertProvider(next: Provider): Store {
  const store = readStore();
  const index = store.providers.findIndex((p) => p.id === next.id);
  const providers = [...store.providers];
  if (index >= 0) providers[index] = next;
  else {
    if (providers.length >= MAX_PROVIDERS) {
      throw new ProviderError("TOO_MANY_PROVIDERS", `at most ${MAX_PROVIDERS} providers`);
    }
    providers.push(next);
  }
  const updated: Store = { ...store, providers };
  writeStore(updated);
  return updated;
}

export function removeProvider(id: string): Store {
  const store = readStore();
  const updated: Store = { ...store, providers: store.providers.filter((p) => p.id !== id) };
  writeStore(updated);
  return updated;
}

// ── Tokens (placeholder credentials handed to containers) ──────────────

export function ensureToken(target: string): string {
  const store = readStore();
  const existing = store.tokens[target];
  if (existing) return existing;
  const token = `hx_${randomBytes(24).toString("hex")}`;
  writeStore({ ...store, tokens: { ...store.tokens, [target]: token } });
  return token;
}

export function targetForToken(token: string | undefined): string | null {
  if (!token) return null;
  for (const [target, value] of Object.entries(readStore().tokens)) {
    if (value === token) return target;
  }
  return null;
}

// ── Client-facing view (keys masked) ───────────────────────────────────

export type PublicProvider = {
  id: string;
  label: string;
  type: ProviderType;
  baseUrl: string;
  enabled: boolean;
  models: ProviderModel[];
  hasKey: boolean;
  apiKeyPreview: string;
  contextWindow?: number;
  maxTokens?: number;
  supportsImages?: boolean;
  streamUsage?: boolean;
};

export function maskKey(key: string): string {
  if (key.length <= 8) return "••••";
  return `${key.slice(0, 4)}…${key.slice(-4)}`;
}

export function toPublic(provider: Provider): PublicProvider {
  return {
    id: provider.id,
    label: provider.label,
    type: provider.type,
    baseUrl: provider.baseUrl,
    enabled: provider.enabled,
    models: provider.models,
    hasKey: provider.apiKey.length > 0,
    apiKeyPreview: maskKey(provider.apiKey),
    ...(provider.contextWindow ? { contextWindow: provider.contextWindow } : {}),
    ...(provider.maxTokens ? { maxTokens: provider.maxTokens } : {}),
    ...(provider.supportsImages ? { supportsImages: true } : {}),
    ...(provider.streamUsage === false ? { streamUsage: false } : {}),
  };
}

export function publicProviders(): PublicProvider[] {
  return listProviders().map(toPublic);
}

// ── The config pi receives inside the container ────────────────────────

export type PiModelsFile = {
  providers: Record<
    string,
    {
      baseUrl: string;
      api: ProviderType;
      apiKey: string;
      models: Record<string, unknown>[];
    }
  >;
};

/**
 * Build the `models.json` handed to the target container.
 *
 * The `apiKey` here is the PLACEHOLDER token, not the real key. `baseUrl` points
 * back at this proxy. Nothing in this object is secret.
 */
export function renderPiModels(
  providers: Provider[],
  token: string,
  /** Resolves a price when the model itself has no manual override. */
  priceFor: (model: ProviderModel, provider: Provider) => ModelPrice | null = () => null,
): PiModelsFile {
  const out: PiModelsFile = { providers: {} };
  for (const provider of providers) {
    if (!provider.enabled || provider.models.length === 0) continue;
    out.providers[`${PI_PROVIDER_PREFIX}${provider.id}`] = {
      baseUrl: `${proxyBaseUrl()}/api/ai/${provider.id}`,
      api: provider.type,
      apiKey: token,
      models: provider.models.map((m) => ({
        id: m.id,
        ...(m.name ? { name: m.name } : {}),
        // Per-model value wins; the provider default fills the gap.
        ...(m.contextWindow ?? provider.contextWindow
          ? { contextWindow: m.contextWindow ?? provider.contextWindow }
          : {}),
        ...(m.maxTokens ?? provider.maxTokens
          ? { maxTokens: m.maxTokens ?? provider.maxTokens }
          : {}),
        ...(m.reasoning ? { reasoning: true } : {}),
        ...(m.input
          ? { input: m.input }
          : provider.supportsImages
            ? { input: ["text", "image"] }
            : {}),
        // Same numbers the usage report uses, so pi's own cost display agrees.
        ...(() => {
          const cost = m.cost ?? priceFor(m, provider);
          return cost
            ? {
                cost: {
                  input: cost.input,
                  output: cost.output,
                  cacheRead: cost.cacheRead ?? 0,
                  cacheWrite: cost.cacheWrite ?? 0,
                },
              }
            : {};
        })(),
      })),
    };
  }
  return out;
}

/**
 * Merge our providers over an existing models.json without touching the rest.
 * Pure on purpose: the proxy tests exercise it without importing dockerode.
 */
export function mergeModelsJson(
  existing: unknown,
  ours: Record<string, unknown>,
): Record<string, unknown> {
  const base =
    existing && typeof existing === "object" && !Array.isArray(existing)
      ? { ...(existing as Record<string, unknown>) }
      : {};

  const currentProviders =
    base.providers && typeof base.providers === "object" && !Array.isArray(base.providers)
      ? (base.providers as Record<string, unknown>)
      : {};

  const preserved: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(currentProviders)) {
    if (key.startsWith(PI_PROVIDER_PREFIX)) continue;
    preserved[key] = value;
  }

  base.providers = { ...preserved, ...ours };
  return base;
}
