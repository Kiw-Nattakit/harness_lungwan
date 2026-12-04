/**
 * Spend budget — the threshold that turns the usage report into an early warning.
 *
 * Stored next to the usage log (`/data/usage-budget.json`, 0600). A budget is in
 * USD because that is how the report prices every call; providers that bill in
 * another currency still produce a USD estimate, so one number is comparable.
 *
 * Only *priced* spend counts. A model with no price is excluded (and counted
 * separately in the report), so a budget can never appear "unused" because the
 * prices are missing.
 */

import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export type Budget = {
  /** null = no daily ceiling. */
  dailyUsd: number | null;
  monthlyUsd: number | null;
};

export const EMPTY_BUDGET: Budget = { dailyUsd: null, monthlyUsd: null };

export function budgetFile(): string {
  return process.env.BUDGET_FILE ?? "/data/usage-budget.json";
}

const warned = new Set<string>();
function warnOnce(message: string): void {
  if (warned.has(message)) return;
  warned.add(message);
  console.warn(`[budget] ${message}`);
}

export class BudgetError extends Error {
  code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "BudgetError";
    this.code = code;
  }
}

export function readBudget(): Budget {
  try {
    const parsed = JSON.parse(readFileSync(budgetFile(), "utf8")) as Partial<Budget>;
    return {
      dailyUsd: toLimit(parsed.dailyUsd),
      monthlyUsd: toLimit(parsed.monthlyUsd),
    };
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== "ENOENT") warnOnce(`cannot read ${budgetFile()}: ${(err as Error).message}`);
    return { ...EMPTY_BUDGET };
  }
}

export function writeBudget(budget: Budget): Budget {
  const file = budgetFile();
  try {
    mkdirSync(dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(budget, null, 2)}\n`, { mode: 0o600 });
    renameSync(tmp, file);
  } catch (err) {
    warnOnce(
      `CANNOT PERSIST budget to ${file}: ${(err as Error).message} — it is in memory until restart`,
    );
  }
  return budget;
}

function toLimit(value: unknown): number | null {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.round(n * 100) / 100;
}

/** Accepts `{ dailyUsd, monthlyUsd }`; `null`, `0` and `""` all mean "no limit". */
export function validateBudgetInput(raw: unknown): Budget {
  if (!raw || typeof raw !== "object") throw new BudgetError("BAD_BUDGET", "budget must be an object");
  const input = raw as Record<string, unknown>;
  const read = (key: string): number | null => {
    const value = input[key];
    if (value === undefined || value === null || value === "") return null;
    const n = Number(value);
    if (!Number.isFinite(n)) throw new BudgetError("BAD_BUDGET", `${key} must be a number`);
    if (n < 0) throw new BudgetError("BAD_BUDGET", `${key} must not be negative`);
    if (n > 1_000_000) throw new BudgetError("BAD_BUDGET", `${key} is unrealistically large`);
    return n === 0 ? null : Math.round(n * 100) / 100;
  };
  return { dailyUsd: read("dailyUsd"), monthlyUsd: read("monthlyUsd") };
}

export type BudgetLevel = "none" | "ok" | "warn" | "over";

export type BudgetStatus = {
  dailyUsd: number | null;
  monthlyUsd: number | null;
  todayUsd: number;
  monthUsd: number;
  dailyPct: number | null;
  monthlyPct: number | null;
  level: BudgetLevel;
  warnings: string[];
};

const WARN_AT = 0.8;

function pct(used: number, limit: number | null): number | null {
  if (limit === null || limit <= 0) return null;
  return Math.round((used / limit) * 1000) / 10;
}

/**
 * Compare spend with the ceilings. The worst of the two wins, so a daily
 * overrun is never hidden by a healthy monthly figure.
 */
export function budgetStatus(
  budget: Budget,
  todayUsd: number,
  monthUsd: number,
): BudgetStatus {
  const dailyPct = pct(todayUsd, budget.dailyUsd);
  const monthlyPct = pct(monthUsd, budget.monthlyUsd);
  const warnings: string[] = [];

  const levelOf = (value: number | null, label: string): BudgetLevel => {
    if (value === null) return "ok";
    if (value >= 100) {
      warnings.push(`${label}เกินงบแล้ว (${value}%)`);
      return "over";
    }
    if (value >= WARN_AT * 100) {
      warnings.push(`${label}ใช้ไป ${value}% ของงบ`);
      return "warn";
    }
    return "ok";
  };

  const dailyLevel = levelOf(dailyPct, "วันนี้");
  const monthlyLevel = levelOf(monthlyPct, "เดือนนี้");
  const order: BudgetLevel[] = ["none", "ok", "warn", "over"];
  const level = order[Math.max(order.indexOf(dailyLevel), order.indexOf(monthlyLevel))]!;

  return {
    dailyUsd: budget.dailyUsd,
    monthlyUsd: budget.monthlyUsd,
    todayUsd: Math.round(todayUsd * 1e6) / 1e6,
    monthUsd: Math.round(monthUsd * 1e6) / 1e6,
    dailyPct,
    monthlyPct,
    level: budget.dailyUsd === null && budget.monthlyUsd === null ? "none" : level,
    warnings,
  };
}
