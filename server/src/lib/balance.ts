/**
 * Provider balance — the "credit remaining" that is *not* in the usage log.
 *
 * The usage report computes spend from token counters. What is left on the
 * account can only be read from the provider, and only some providers expose an
 * endpoint for it:
 *
 *   OpenRouter  GET /api/v1/credits   account credits purchased vs used
 *               GET /api/v1/key       per-key usage and optional limit
 *   DeepSeek    GET /user/balance     balance per currency (CNY by default)
 *
 * Both are plain metadata calls: free, but they need the API key — which this
 * process already holds, so nothing is asked of the operator. OpenAI and
 * Anthropic (ordinary API keys) have no balance endpoint at all; those providers
 * keep showing the estimated spend only, and this module says so by omission
 * instead of inventing a number.
 *
 * Results are cached (`BALANCE_TTL_MS`, 15 min) because balances move slowly and
 * the report must not hit a vendor on every page open.
 */

import type { Provider } from "./providers.ts";

export type BalanceKind = "openrouter" | "deepseek";

export type BalanceEntry = {
  /** Provider id in the harness store (never the key). */
  provider: string;
  label: string;
  kind: BalanceKind;
  /** ISO currency the numbers below are in; never mixed across entries. */
  currency: string;
  /** What is left, when the provider reports it. */
  remaining: number | null;
  /** Spend this endpoint reports (may cover more than the harness itself). */
  used: number | null;
  /** A key-level cap, when one is configured. */
  limit: number | null;
  /** OpenRouter only: free-tier keys have no credits to spend. */
  freeTier?: boolean;
  error: string | null;
};

export type BalanceReport = {
  /** null when nothing has been fetched yet. */
  checkedAt: string | null;
  entries: BalanceEntry[];
  /** Providers that have no balance endpoint — spend is estimate-only. */
  unsupported: { provider: string; label: string }[];
};

export function balanceTtlMs(): number {
  const raw = Number(process.env.BALANCE_TTL_MS ?? String(15 * 60 * 1000));
  return Number.isFinite(raw) && raw >= 30_000 ? Math.trunc(raw) : 15 * 60 * 1000;
}

/** Which adapter speaks to this provider, judged by its baseUrl host. */
export function balanceAdapter(baseUrl: string): BalanceKind | null {
  let host = "";
  try {
    host = new URL(baseUrl).host.toLowerCase();
  } catch {
    return null;
  }
  if (host.endsWith("openrouter.ai")) return "openrouter";
  if (host.endsWith("deepseek.com")) return "deepseek";
  return null;
}

// ── Response parsers (pure) ────────────────────────────────────────────

function num(value: unknown): number | null {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : null;
}

function pick(record: unknown, key: string): unknown {
  return record && typeof record === "object" ? (record as Record<string, unknown>)[key] : undefined;
}

/** `{ data: { total_credits, total_usage } }` */
export function parseOpenRouterCredits(body: unknown): { total: number; used: number } | null {
  const data = pick(body, "data") ?? body;
  const total = num(pick(data, "total_credits"));
  const used = num(pick(data, "total_usage"));
  if (total === null || used === null) return null;
  return { total, used };
}

/** `{ data: { usage, limit, limit_remaining, is_free_tier } }` */
export function parseOpenRouterKey(body: unknown): {
  usage: number | null;
  limit: number | null;
  remaining: number | null;
  freeTier: boolean;
} | null {
  const data = pick(body, "data") ?? body;
  if (!data || typeof data !== "object") return null;
  return {
    usage: num(pick(data, "usage")),
    limit: num(pick(data, "limit")),
    remaining: num(pick(data, "limit_remaining")),
    freeTier: pick(data, "is_free_tier") === true,
  };
}

/** `{ balance_infos: [{ currency, total_balance, ... }] }` */
export function parseDeepSeekBalance(body: unknown): {
  currency: string;
  remaining: number | null;
} | null {
  const infos = pick(body, "balance_infos");
  const first = Array.isArray(infos) ? infos[0] : null;
  if (!first || typeof first !== "object") return null;
  const currency = typeof pick(first, "currency") === "string" ? (pick(first, "currency") as string) : "CNY";
  return { currency, remaining: num(pick(first, "total_balance")) };
}

// ── Cache ──────────────────────────────────────────────────────────────

let cache: { at: number; report: BalanceReport } | null = null;

/** Provider config changed: the next read must not reuse the old answer. */
export function clearBalanceCache(): void {
  cache = null;
}

const TIMEOUT_MS = 8000;

async function getJson(url: string, apiKey: string): Promise<unknown> {
  const res = await fetch(url, {
    headers: {
      authorization: `Bearer ${apiKey}`,
      accept: "application/json",
    },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`upstream ${res.status}`);
  return (await res.json()) as unknown;
}

async function readOpenRouter(provider: Provider): Promise<BalanceEntry> {
  const base = new URL(provider.baseUrl);
  const root = `${base.origin}/api/v1`;
  const entry: BalanceEntry = {
    provider: provider.id,
    label: provider.label,
    kind: "openrouter",
    currency: "USD",
    remaining: null,
    used: null,
    limit: null,
    error: null,
  };

  const [credits, key] = await Promise.allSettled([
    getJson(`${root}/credits`, provider.apiKey),
    getJson(`${root}/key`, provider.apiKey),
  ]);

  if (credits.status === "fulfilled") {
    const parsed = parseOpenRouterCredits(credits.value);
    if (parsed) {
      entry.remaining = Math.round((parsed.total - parsed.used) * 1e6) / 1e6;
      entry.used = parsed.used;
    }
  }
  if (key.status === "fulfilled") {
    const parsed = parseOpenRouterKey(key.value);
    if (parsed) {
      entry.freeTier = parsed.freeTier;
      if (parsed.limit !== null) entry.limit = parsed.limit;
      if (parsed.usage !== null) entry.used = parsed.usage;
      // A key-level remaining beats the account-wide one when a cap exists.
      if (parsed.remaining !== null) entry.remaining = parsed.remaining;
    }
  }

  if (entry.remaining === null && entry.used === null) {
    const reason =
      credits.status === "rejected"
        ? (credits.reason as Error).message
        : key.status === "rejected"
          ? (key.reason as Error).message
          : "response had no balance fields";
    entry.error = reason;
  }
  return entry;
}

async function readDeepSeek(provider: Provider): Promise<BalanceEntry> {
  const entry: BalanceEntry = {
    provider: provider.id,
    label: provider.label,
    kind: "deepseek",
    currency: "CNY",
    remaining: null,
    used: null,
    limit: null,
    error: null,
  };
  try {
    const body = await getJson("https://api.deepseek.com/user/balance", provider.apiKey);
    const parsed = parseDeepSeekBalance(body);
    if (!parsed) {
      entry.error = "response had no balance fields";
      return entry;
    }
    entry.currency = parsed.currency;
    entry.remaining = parsed.remaining;
  } catch (err) {
    entry.error = err instanceof Error ? err.message : String(err);
  }
  return entry;
}

/**
 * Balances for every configured provider that exposes one.
 *
 * Never throws: a failing vendor becomes an entry with `error` set, and a
 * provider with no endpoint is listed under `unsupported` so the UI can say
 * "estimate only" rather than show a blank.
 */
export async function readBalances(providers: Provider[], force = false): Promise<BalanceReport> {
  if (!force && cache && Date.now() - cache.at < balanceTtlMs()) return cache.report;

  const supported = providers.filter((provider) => provider.enabled && balanceAdapter(provider.baseUrl));
  const unsupported = providers
    .filter((provider) => provider.enabled && !balanceAdapter(provider.baseUrl))
    .map((provider) => ({ provider: provider.id, label: provider.label }));

  const entries = await Promise.all(
    supported.map((provider) =>
      balanceAdapter(provider.baseUrl) === "deepseek"
        ? readDeepSeek(provider)
        : readOpenRouter(provider),
    ),
  );

  const report: BalanceReport = {
    checkedAt: new Date().toISOString(),
    entries,
    unsupported,
  };
  cache = { at: Date.now(), report };
  return report;
}

/** Provider ids that can report a balance — used by the report UI's hint. */
export function supportedProviders(providers: Provider[]): string[] {
  return providers
    .filter((provider) => provider.enabled && balanceAdapter(provider.baseUrl))
    .map((provider) => provider.id);
}
