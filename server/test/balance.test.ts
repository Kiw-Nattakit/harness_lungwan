/**
 * Balance adapter tests.
 *
 * A wrong number here tells the operator they have money they do not have, so the
 * parsers are asserted against the documented response shapes, and a provider
 * without an endpoint must stay "unsupported" rather than reporting zero.
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  balanceAdapter,
  parseDeepSeekBalance,
  parseOpenRouterCredits,
  parseOpenRouterKey,
  readBalances,
  supportedProviders,
} from "../src/lib/balance.ts";
import type { Provider } from "../src/lib/providers.ts";

function provider(over: Partial<Provider>): Provider {
  return {
    id: "p",
    label: "P",
    type: "openai-completions",
    baseUrl: "https://example.test/v1",
    apiKey: "sk-test",
    models: [{ id: "m" }],
    enabled: true,
    ...over,
  };
}

test("balanceAdapter: detected by host, not by provider id", () => {
  assert.equal(balanceAdapter("https://openrouter.ai/api/v1"), "openrouter");
  assert.equal(balanceAdapter("https://api.deepseek.com/v1"), "deepseek");
  assert.equal(balanceAdapter("https://api.openai.com/v1"), null);
  assert.equal(balanceAdapter("https://api.anthropic.com"), null);
  assert.equal(balanceAdapter("not a url"), null);
});

test("OpenRouter credits: remaining is purchased minus used", () => {
  const parsed = parseOpenRouterCredits({ data: { total_credits: 20, total_usage: 3.5 } });
  assert.deepEqual(parsed, { total: 20, used: 3.5 });
  assert.equal(parseOpenRouterCredits({ data: {} }), null);
});

test("OpenRouter key: usage, limit and remaining are optional", () => {
  const withLimit = parseOpenRouterKey({
    data: { usage: 1.25, limit: 10, limit_remaining: 8.75, is_free_tier: false },
  });
  assert.deepEqual(withLimit, { usage: 1.25, limit: 10, remaining: 8.75, freeTier: false });

  const noLimit = parseOpenRouterKey({ data: { usage: 4 } });
  assert.equal(noLimit?.limit, null);
  assert.equal(noLimit?.remaining, null);
});

test("DeepSeek balance: currency travels with the number", () => {
  const parsed = parseDeepSeekBalance({
    is_available: true,
    balance_infos: [{ currency: "CNY", total_balance: "110.55", granted_balance: "10.00" }],
  });
  assert.deepEqual(parsed, { currency: "CNY", remaining: 110.55 });
  assert.equal(parseDeepSeekBalance({}), null);
});

test("readBalances: providers without an endpoint are reported as unsupported", async () => {
  const report = await readBalances(
    [provider({ id: "openai", baseUrl: "https://api.openai.com/v1" })],
    true,
  );
  assert.deepEqual(report.entries, []);
  assert.deepEqual(
    report.unsupported.map((entry) => entry.provider),
    ["openai"],
  );
  assert.ok(report.checkedAt);
  assert.deepEqual(
    supportedProviders([
      provider({ id: "openrouter", baseUrl: "https://openrouter.ai/api/v1" }),
      provider({ id: "openai", baseUrl: "https://api.openai.com/v1" }),
      provider({ id: "off", baseUrl: "https://openrouter.ai/api/v1", enabled: false }),
    ]),
    ["openrouter"],
  );
});
