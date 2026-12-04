/**
 * Spend budget tests — the thresholds that make the report act as a warning.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  BudgetError,
  budgetStatus,
  readBudget,
  validateBudgetInput,
  writeBudget,
} from "../src/lib/budget.ts";

test("budgetStatus: no limits means level none", () => {
  const status = budgetStatus({ dailyUsd: null, monthlyUsd: null }, 3, 40);
  assert.equal(status.level, "none");
  assert.deepEqual(status.warnings, []);
  assert.equal(status.dailyPct, null);
});

test("budgetStatus: percentages, warn at 80%, over at 100%", () => {
  const ok = budgetStatus({ dailyUsd: 10, monthlyUsd: null }, 2, 0);
  assert.equal(ok.level, "ok");
  assert.equal(ok.dailyPct, 20);

  const warn = budgetStatus({ dailyUsd: 10, monthlyUsd: null }, 8.5, 0);
  assert.equal(warn.level, "warn");
  assert.match(warn.warnings[0] ?? "", /85%/);

  const over = budgetStatus({ dailyUsd: 10, monthlyUsd: null }, 12, 0);
  assert.equal(over.level, "over");
  assert.match(over.warnings[0] ?? "", /เกินงบ/);
});

test("budgetStatus: the worse of daily and monthly wins", () => {
  const status = budgetStatus({ dailyUsd: 10, monthlyUsd: 100 }, 1, 130);
  assert.equal(status.level, "over");
  assert.equal(status.monthlyPct, 130);
  assert.equal(status.warnings.length, 1);
});

test("validateBudgetInput: blank and zero disable a limit", () => {
  assert.deepEqual(validateBudgetInput({ dailyUsd: "", monthlyUsd: 0 }), {
    dailyUsd: null,
    monthlyUsd: null,
  });
  assert.deepEqual(validateBudgetInput({ dailyUsd: 2.5, monthlyUsd: "40" }), {
    dailyUsd: 2.5,
    monthlyUsd: 40,
  });
  assert.throws(() => validateBudgetInput({ dailyUsd: -1 }), BudgetError);
  assert.throws(() => validateBudgetInput({ dailyUsd: "abc" }), BudgetError);
});

test("budget store round-trips on disk", () => {
  const dir = mkdtempSync(join(tmpdir(), "harness-budget-"));
  const previous = process.env.BUDGET_FILE;
  process.env.BUDGET_FILE = join(dir, "budget.json");
  try {
    assert.deepEqual(readBudget(), { dailyUsd: null, monthlyUsd: null });
    writeBudget({ dailyUsd: 5, monthlyUsd: 100 });
    assert.deepEqual(readBudget(), { dailyUsd: 5, monthlyUsd: 100 });
  } finally {
    if (previous === undefined) delete process.env.BUDGET_FILE;
    else process.env.BUDGET_FILE = previous;
    rmSync(dir, { recursive: true, force: true });
  }
});
