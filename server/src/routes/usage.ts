/**
 * REST: /api/usage — what the AI actually consumed (docs/USAGE.md).
 *
 * The data comes from `/data/usage.jsonl`, one line per proxied model call. This
 * route only reads; the file is written by the AI proxy. Everything is scoped to
 * the operator's timezone so "today" means their today.
 */

import type { Hono } from "hono";

import { readBalances } from "../lib/balance.ts";
import {
  BudgetError,
  budgetStatus,
  readBudget,
  validateBudgetInput,
  writeBudget,
} from "../lib/budget.ts";
import { refreshPricing, readCatalogue, pricingSource } from "../lib/pricing.ts";
import { listProviders } from "../lib/providers.ts";
import {
  addToBucket,
  dayKey,
  emptyBucket,
  groupUsage,
  reportTimeZone,
  type UsageEntry,
} from "../lib/usage.ts";
import { readUsage, usageStorageStatus } from "../lib/usage-store.ts";

/** Day keys for the last `n` days (oldest first), including today. */
function lastDayKeys(n: number, timeZone: string): string[] {
  const keys: string[] = [];
  const dayMs = 24 * 60 * 60 * 1000;
  // 12:00 UTC keeps the local calendar day stable for every real timezone.
  const anchor = Date.now();
  for (let i = n - 1; i >= 0; i -= 1) {
    keys.push(dayKey(new Date(anchor - i * dayMs), timeZone));
  }
  return [...new Set(keys)];
}

function sumEntries(entries: UsageEntry[], key: string) {
  const bucket = emptyBucket(key);
  for (const entry of entries) addToBucket(bucket, entry);
  return bucket;
}

export function registerUsageRoutes(app: Hono): void {
  app.get("/api/usage", (c) => {
    const requested = Number(c.req.query("days") ?? "30");
    const days = Number.isFinite(requested) ? Math.min(365, Math.max(1, Math.trunc(requested))) : 30;
    const timeZone = reportTimeZone();

    const { entries, malformed } = readUsage();
    const keys = lastDayKeys(days, timeZone);
    const from = keys[0] ?? dayKey(new Date(), timeZone);
    const inRange = entries.filter((entry) => entry.day >= from);

    const byDay = new Map(groupUsage(inRange, (entry) => entry.day).map((b) => [b.key, b]));
    const daySeries = keys.map((key) => byDay.get(key) ?? emptyBucket(key));

    const todayKey = dayKey(new Date(), timeZone);
    const last7Key = lastDayKeys(7, timeZone)[0] ?? todayKey;
    const last30Key = lastDayKeys(30, timeZone)[0] ?? todayKey;

    const byModel = groupUsage(inRange, (entry) => `${entry.provider}\u0000${entry.model}`).map(
      (bucket) => {
        const [provider = "", model = ""] = bucket.key.split("\u0000");
        return { provider, model, ...bucket, key: undefined };
      },
    );

    const monthPrefix = todayKey.slice(0, 7);
    const monthUsd = entries
      .filter((entry) => entry.day.startsWith(monthPrefix) && entry.usd !== null)
      .reduce((sum, entry) => sum + (entry.usd ?? 0), 0);
    const todayUsd = entries
      .filter((entry) => entry.day === todayKey && entry.usd !== null)
      .reduce((sum, entry) => sum + (entry.usd ?? 0), 0);

    const unpriced = byModel
      .filter((bucket) => bucket.unpricedRequests > 0)
      .map((bucket) => ({
        provider: bucket.provider,
        model: bucket.model,
        requests: bucket.unpricedRequests,
        tokens: bucket.tokens,
      }));

    return c.json({
      range: { days, from, to: todayKey, timeZone },
      totals: {
        today: sumEntries(
          entries.filter((entry) => entry.day === todayKey),
          "today",
        ),
        last7: sumEntries(
          entries.filter((entry) => entry.day >= last7Key),
          "last7",
        ),
        last30: sumEntries(
          entries.filter((entry) => entry.day >= last30Key),
          "last30",
        ),
        all: sumEntries(entries, "all"),
      },
      days: daySeries,
      byModel: byModel.map(({ key: _key, ...rest }) => rest),
      byTarget: groupUsage(inRange, (entry) => entry.target),
      unpriced,
      budget: budgetStatus(readBudget(), todayUsd, monthUsd),
      entries: entries.length,
      malformed,
      storage: usageStorageStatus(),
      pricing: {
        source: readCatalogue().source || pricingSource(),
        fetchedAt: readCatalogue().fetchedAt,
        models: Object.keys(readCatalogue().models).length,
      },
    });
  });

  /**
   * Credit remaining, for the providers that expose an endpoint (OpenRouter,
   * DeepSeek). Cached for `BALANCE_TTL_MS`; `?refresh=1` forces a check.
   * Providers without one are listed under `unsupported` — they stay on
   * estimate-only spend, never a made-up balance.
   */
  app.get("/api/usage/balance", async (c) => {
    const report = await readBalances(listProviders(), c.req.query("refresh") === "1");
    return c.json(report);
  });

  /** Set the daily/monthly spend ceilings. Body: { dailyUsd, monthlyUsd } */
  app.put("/api/usage/budget", async (c) => {
    try {
      const budget = validateBudgetInput(await c.req.json());
      writeBudget(budget);
      const { entries } = readUsage();
      const todayKey = dayKey(new Date(), reportTimeZone());
      const monthPrefix = todayKey.slice(0, 7);
      const sum = (predicate: (entry: UsageEntry) => boolean) =>
        entries
          .filter((entry) => entry.usd !== null && predicate(entry))
          .reduce((total, entry) => total + (entry.usd ?? 0), 0);
      const status = budgetStatus(
        budget,
        sum((entry) => entry.day === todayKey),
        sum((entry) => entry.day.startsWith(monthPrefix)),
      );
      return c.json({ budget, status });
    } catch (err) {
      if (err instanceof BudgetError) {
        return c.json({ error: { code: err.code, message: err.message } }, 400);
      }
      return c.json(
        { error: { code: "INTERNAL", message: err instanceof Error ? err.message : "error" } },
        500,
      );
    }
  });

  /** Re-fetch the OpenRouter catalogue used for pricing. */
  app.post("/api/usage/pricing/refresh", async (c) => {
    const result = await refreshPricing();
    return c.json(result, result.ok ? 200 : 502);
  });
}
