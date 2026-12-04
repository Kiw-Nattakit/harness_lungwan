/**
 * Usage log storage tests.
 *
 * The log is append-only JSONL on a mounted volume. The contract: a malformed
 * line never breaks a read, retention prunes by age, and the size cap trims the
 * oldest entries first so the newest day's numbers survive.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, chmodSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  appendUsage,
  parseUsageLine,
  pruneUsage,
  readUsage,
  usageStorageStatus,
} from "../src/lib/usage-store.ts";
import type { UsageEntry } from "../src/lib/usage.ts";

function entry(over: Partial<UsageEntry> = {}): UsageEntry {
  return {
    ts: new Date().toISOString(),
    day: "2026-01-01",
    target: "ai-sandbox",
    provider: "openrouter",
    model: "openai/gpt-4o",
    mode: "stream",
    status: 200,
    durationMs: 1200,
    input: 100,
    output: 50,
    cacheRead: 0,
    cacheWrite: 0,
    reasoning: 0,
    usd: 0.0025,
    pricing: "catalogue",
    usageKnown: true,
    ...over,
  };
}

async function withStore<T>(fn: (file: string) => T, env: Record<string, string> = {}): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), "harness-usage-"));
  const file = join(dir, "usage.jsonl");
  const previous: Record<string, string | undefined> = {};
  const keys = ["USAGE_FILE", "USAGE_RETENTION_DAYS", "USAGE_MAX_BYTES"];
  for (const key of keys) previous[key] = process.env[key];
  process.env.USAGE_FILE = file;
  for (const [key, value] of Object.entries(env)) process.env[key] = value;
  try {
    return fn(file);
  } finally {
    for (const key of keys) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
    rmSync(dir, { recursive: true, force: true });
  }
}

test("append then read round-trips every field", async () => {
  await withStore((file) => {
    const before = usageStorageStatus();
    assert.equal(before.writable, true);

    appendUsage(entry({ input: 11, usd: null, pricing: null, usageKnown: false }));
    appendUsage(entry({ input: 99, model: "other" }));

    const { entries, malformed } = readUsage();
    assert.equal(malformed, 0);
    assert.equal(entries.length, 2);
    assert.equal(entries[0]?.input, 11);
    assert.equal(entries[0]?.usd, null);
    assert.equal(entries[0]?.usageKnown, false);
    assert.equal(entries[1]?.model, "other");
    assert.equal(usageStorageStatus().bytes, readFileSync(file, "utf8").length);
  });
});

test("a malformed line is skipped, not fatal", async () => {
  await withStore((file) => {
    appendUsage(entry({}));
    appendFileSync(file, "not json\n{\"ts\":\"x\"}\n\n");
    const { entries, malformed } = readUsage();
    assert.equal(entries.length, 1);
    assert.equal(malformed, 2);
    assert.equal(parseUsageLine(""), null);
  });
});

test("append to an unwritable directory never throws", async () => {
  const dir = mkdtempSync(join(tmpdir(), "harness-usage-ro-"));
  const previous = process.env.USAGE_FILE;
  try {
    chmodSync(dir, 0o500); // directory itself is readable but not writable
    process.env.USAGE_FILE = join(dir, "nested", "usage.jsonl");
    assert.equal(usageStorageStatus().writable, false);
    assert.doesNotThrow(() => appendUsage(entry({})));
  } finally {
    chmodSync(dir, 0o700);
    if (previous === undefined) delete process.env.USAGE_FILE;
    else process.env.USAGE_FILE = previous;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("prune drops entries older than the retention window", async () => {
  await withStore(
    () => {
      const now = new Date("2026-06-01T12:00:00Z");
      appendUsage(entry({ ts: "2026-05-31T10:00:00Z", day: "2026-05-31" }));
      appendUsage(entry({ ts: "2026-04-01T10:00:00Z", day: "2026-04-01" }));
      appendUsage(entry({ ts: "2025-01-01T10:00:00Z", day: "2025-01-01" }));

      const result = pruneUsage(now);
      assert.equal(result.dropped, 2);
      assert.equal(result.kept, 1);
      assert.deepEqual(
        readUsage().entries.map((e) => e.day),
        ["2026-05-31"],
      );
    },
    { USAGE_RETENTION_DAYS: "30" },
  );
});

test("prune trims the oldest entries when the file exceeds the size cap", async () => {
  await withStore(
    () => {
      for (let i = 0; i < 40; i += 1) {
        appendUsage(entry({ ts: new Date().toISOString(), day: `2026-01-${String((i % 28) + 1).padStart(2, "0")}` }));
      }
      const before = readUsage().entries.length;
      assert.equal(before, 40);

      const result = pruneUsage(new Date());
      assert.ok(result.dropped > 0);
      assert.ok(result.bytes <= 4096, `bytes ${result.bytes}`);
      // the newest lines survive
      const after = readUsage().entries;
      assert.ok(after.length > 0);
      assert.equal(after[after.length - 1]?.day, "2026-01-12");
    },
    { USAGE_MAX_BYTES: "4096" },
  );
});
