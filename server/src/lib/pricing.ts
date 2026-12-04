/**
 * Price catalogue — what the report multiplies tokens by.
 *
 * Source: OpenRouter's public model list (`/api/v1/models`), which carries a
 * price for hundreds of models from many vendors. It is the practical "base
 * price" for a multi-provider setup; a provider that is not in the catalogue
 * still shows tokens, just no dollars (the report says so explicitly instead of
 * pretending the call was free).
 *
 * The catalogue is cached on the /data volume so the proxy and the report work
 * offline and do not hit openrouter.ai on every request.
 */

import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import {
  EMPTY_CATALOGUE,
  lookupPrice,
  parseOpenRouterCatalogue,
  type ModelPrice,
  type PriceCatalogue,
} from "./usage.ts";

export function pricingFile(): string {
  return process.env.PRICING_FILE ?? "/data/pricing.json";
}

export function pricingSource(): string {
  return process.env.PRICING_SOURCE ?? "https://openrouter.ai/api/v1/models";
}

export function pricingTtlMs(): number {
  const raw = Number(process.env.PRICING_TTL_MS ?? String(24 * 60 * 60 * 1000));
  return Number.isFinite(raw) && raw >= 60_000 ? Math.trunc(raw) : 24 * 60 * 60 * 1000;
}

let cache: { mtimeMs: number; catalogue: PriceCatalogue } | null = null;
const warned = new Set<string>();
function warnOnce(message: string): void {
  if (warned.has(message)) return;
  warned.add(message);
  console.warn(`[pricing] ${message}`);
}

export function readCatalogue(): PriceCatalogue {
  const file = pricingFile();
  try {
    if (!existsSync(file)) return { ...EMPTY_CATALOGUE, source: pricingSource() };
    const stat = statSync(file);
    if (cache && cache.mtimeMs === stat.mtimeMs) return cache.catalogue;
    const parsed = JSON.parse(readFileSync(file, "utf8")) as Partial<PriceCatalogue>;
    const models: Record<string, ModelPrice> = {};
    for (const [id, price] of Object.entries(parsed.models ?? {})) {
      if (!price || typeof price !== "object") continue;
      const input = Number(price.input);
      const output = Number(price.output);
      if (!Number.isFinite(input) || !Number.isFinite(output)) continue;
      models[id.toLowerCase()] = {
        input,
        output,
        ...(Number.isFinite(Number(price.cacheRead)) ? { cacheRead: Number(price.cacheRead) } : {}),
        ...(Number.isFinite(Number(price.cacheWrite))
          ? { cacheWrite: Number(price.cacheWrite) }
          : {}),
      };
    }
    const catalogue: PriceCatalogue = {
      source: typeof parsed.source === "string" ? parsed.source : pricingSource(),
      fetchedAt: typeof parsed.fetchedAt === "string" ? parsed.fetchedAt : null,
      models,
    };
    cache = { mtimeMs: stat.mtimeMs, catalogue };
    return catalogue;
  } catch (err) {
    warnOnce(`cannot read ${file}: ${(err as Error).message} — treating every call as unpriced`);
    return { ...EMPTY_CATALOGUE, source: pricingSource() };
  }
}

function writeCatalogue(catalogue: PriceCatalogue): void {
  const file = pricingFile();
  try {
    mkdirSync(dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(catalogue)}\n`, { mode: 0o600 });
    renameSync(tmp, file);
    cache = { mtimeMs: statSync(file).mtimeMs, catalogue };
  } catch (err) {
    warnOnce(
      `CANNOT PERSIST price catalogue to ${file}: ${(err as Error).message} — ` +
        "prices will be fetched again after a restart",
    );
    cache = { mtimeMs: 0, catalogue };
  }
}

export type RefreshResult = {
  ok: boolean;
  source: string;
  fetchedAt: string | null;
  models: number;
  error: string | null;
};

/** Fetch the catalogue from `PRICING_SOURCE` and cache it. */
export async function refreshPricing(): Promise<RefreshResult> {
  const source = pricingSource();
  try {
    const res = await fetch(source, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) {
      return { ok: false, source, fetchedAt: null, models: 0, error: `upstream ${res.status}` };
    }
    const body: unknown = await res.json();
    const catalogue = parseOpenRouterCatalogue(body, source);
    const count = Object.keys(catalogue.models).length;
    if (count === 0) {
      return { ok: false, source, fetchedAt: null, models: 0, error: "response had no prices" };
    }
    writeCatalogue(catalogue);
    return { ok: true, source, fetchedAt: catalogue.fetchedAt, models: count, error: null };
  } catch (err) {
    return {
      ok: false,
      source,
      fetchedAt: null,
      models: 0,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/** Refresh on boot only when the cached catalogue is older than the TTL. */
export async function ensureFreshPricing(): Promise<RefreshResult | null> {
  const catalogue = readCatalogue();
  if (Object.keys(catalogue.models).length > 0 && catalogue.fetchedAt) {
    const age = Date.now() - Date.parse(catalogue.fetchedAt);
    if (Number.isFinite(age) && age < pricingTtlMs()) return null;
  }
  return refreshPricing();
}

export type PricingSource = "manual" | "catalogue";

export type ResolvedPrice = { price: ModelPrice; source: PricingSource };

/** Minimal shape needed from a provider — avoids importing the store here. */
export type PricableProvider = {
  baseUrl: string;
  models: { id: string; cost?: ModelPrice }[];
};

/**
 * Manual override first (exact id, then the longest configured id that the
 * response's model name starts with — providers often answer with a snapshot
 * such as `gpt-4o-2024-08-06` for a configured `gpt-4o`), then the catalogue.
 */
export function priceForModel(
  catalogue: PriceCatalogue,
  modelId: string,
  provider: PricableProvider | null,
): ResolvedPrice | null {
  const id = modelId.trim().toLowerCase();
  if (provider && id) {
    const models = provider.models.filter((model) => model.cost);
    const exact = models.find((model) => model.id.toLowerCase() === id);
    if (exact?.cost) return { price: exact.cost, source: "manual" };
    const prefix = models
      .filter((model) => id.startsWith(model.id.toLowerCase()))
      .sort((a, b) => b.id.length - a.id.length)[0];
    if (prefix?.cost) return { price: prefix.cost, source: "manual" };
  }
  const fromCatalogue = lookupPrice(catalogue, modelId, provider?.baseUrl ?? "");
  return fromCatalogue ? { price: fromCatalogue, source: "catalogue" } : null;
}
