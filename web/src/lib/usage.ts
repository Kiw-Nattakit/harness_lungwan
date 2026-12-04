/**
 * Usage report client — talks to /api/usage.
 *
 * Every number here was counted by the AI proxy from the provider's own `usage`
 * field (docs/USAGE.md). `usd` is `null` for calls that had no catalogue price;
 * the UI must show those as unknown, never as free.
 */

export type UsageTotals = {
  key: string;
  requests: number;
  errors: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  tokens: number;
  usd: number;
  unpricedRequests: number;
};

export type UsageModelRow = {
  provider: string;
  model: string;
  requests: number;
  errors: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  tokens: number;
  usd: number;
  unpricedRequests: number;
};

export type UsageTargetRow = UsageModelRow & { key: string };

export type BalanceEntry = {
  provider: string;
  label: string;
  kind: "openrouter" | "deepseek";
  currency: string;
  remaining: number | null;
  used: number | null;
  limit: number | null;
  freeTier?: boolean;
  error: string | null;
};

export type BalanceReport = {
  checkedAt: string | null;
  entries: BalanceEntry[];
  unsupported: { provider: string; label: string }[];
};

export type BudgetStatus = {
  dailyUsd: number | null;
  monthlyUsd: number | null;
  todayUsd: number;
  monthUsd: number;
  dailyPct: number | null;
  monthlyPct: number | null;
  level: "none" | "ok" | "warn" | "over";
  warnings: string[];
};

export type UsageReport = {
  range: { days: number; from: string; to: string; timeZone: string };
  totals: { today: UsageTotals; last7: UsageTotals; last30: UsageTotals; all: UsageTotals };
  days: UsageTotals[];
  byModel: UsageModelRow[];
  byTarget: UsageTargetRow[];
  unpriced: { provider: string; model: string; requests: number; tokens: number }[];
  budget: BudgetStatus;
  entries: number;
  malformed: number;
  storage: { path: string; writable: boolean; error: string | null; bytes: number };
  pricing: { source: string; fetchedAt: string | null; models: number };
};

export async function fetchUsage(days: number): Promise<UsageReport> {
  const res = await fetch(`/api/usage?days=${days}`);
  if (!res.ok) throw new Error(await errorText(res));
  return (await res.json()) as UsageReport;
}

export async function fetchBalance(refresh = false): Promise<BalanceReport> {
  const res = await fetch(`/api/usage/balance${refresh ? "?refresh=1" : ""}`);
  if (!res.ok) throw new Error(await errorText(res));
  return (await res.json()) as BalanceReport;
}

export async function saveBudget(input: {
  dailyUsd: number | null;
  monthlyUsd: number | null;
}): Promise<{ status: BudgetStatus }> {
  const res = await fetch("/api/usage/budget", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error(await errorText(res));
  return (await res.json()) as { status: BudgetStatus };
}

export type PricingRefresh = {
  ok: boolean;
  source: string;
  fetchedAt: string | null;
  models: number;
  error: string | null;
};

export async function refreshPricing(): Promise<PricingRefresh> {
  const res = await fetch("/api/usage/pricing/refresh", { method: "POST" });
  const body = (await res.json().catch(() => null)) as PricingRefresh | null;
  if (!body) throw new Error(`HTTP ${res.status}`);
  return body;
}

async function errorText(res: Response): Promise<string> {
  const body = await res.json().catch(() => null);
  return body?.error?.message ?? `HTTP ${res.status}`;
}

// ── Formatting (shared with the CSV export) ────────────────────────────

export function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(n >= 10_000 ? 0 : 1)}k`;
  return String(n);
}

export function formatUsd(n: number): string {
  if (!Number.isFinite(n)) return "$0";
  if (n === 0) return "$0";
  if (n < 0.01) return `$${n.toFixed(4)}`;
  if (n < 1) return `$${n.toFixed(3)}`;
  return `$${n.toFixed(2)}`;
}

/** Currency-tagged money — never add CNY to USD, so the symbol travels with it. */
export function formatMoney(n: number, currency: string): string {
  const symbol = currency === "USD" ? "$" : currency === "CNY" ? "¥" : "";
  const value = Math.abs(n) >= 1 ? n.toFixed(2) : n.toFixed(4);
  return symbol ? `${symbol}${value}` : `${value} ${currency}`;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** Per-day CSV: the "how much per day" answer in a spreadsheet. */
export function toCsv(report: UsageReport): string {
  const head = [
    "day",
    "requests",
    "errors",
    "input_tokens",
    "output_tokens",
    "cache_read_tokens",
    "cache_write_tokens",
    "total_tokens",
    "usd_estimated",
    "requests_without_price",
  ];
  const rows = report.days.map((day) =>
    [
      day.key,
      day.requests,
      day.errors,
      day.input,
      day.output,
      day.cacheRead,
      day.cacheWrite,
      day.tokens,
      day.usd.toFixed(6),
      day.unpricedRequests,
    ].join(","),
  );
  return `${[head.join(","), ...rows].join("\n")}\n`;
}
