/**
 * Token accounting tests.
 *
 * The parser sits between a provider and the browser, so the contract is:
 * never alter the stream, never throw, and read exactly what the provider
 * reported. Every number in the report depends on these assertions.
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  createUsageExtractor,
  dayKey,
  estimateUsd,
  groupUsage,
  lookupPrice,
  mergeUsage,
  normalizeModelName,
  sameModelFamily,
  parseOpenRouterCatalogue,
  totalTokens,
  usageFromAnthropic,
  usageFromOpenAI,
  emptyBucket,
  addToBucket,
  type UsageEntry,
} from "../src/lib/usage.ts";
import { withStreamUsage } from "../src/lib/ai-forward.ts";

const enc = new TextEncoder();

function sse(records: unknown[]): string {
  return records.map((record) => `data: ${JSON.stringify(record)}\n\n`).join("") + "data: [DONE]\n\n";
}

// ── Usage shapes ───────────────────────────────────────────────────────

test("OpenAI usage: cached tokens are subtracted from the prompt total", () => {
  const usage = usageFromOpenAI({
    prompt_tokens: 1000,
    completion_tokens: 200,
    prompt_tokens_details: { cached_tokens: 400 },
    completion_tokens_details: { reasoning_tokens: 50 },
  });
  assert.deepEqual(usage, { input: 600, output: 200, cacheRead: 400, cacheWrite: 0, reasoning: 50 });
  assert.equal(totalTokens(usage!), 1200);
});

test("OpenAI usage: DeepSeek cache-hit field is understood", () => {
  const usage = usageFromOpenAI({ prompt_tokens: 500, completion_tokens: 10, prompt_cache_hit_tokens: 300 });
  assert.equal(usage?.cacheRead, 300);
  assert.equal(usage?.input, 200);
});

test("OpenAI usage: an empty block is 'unknown', not zero", () => {
  assert.equal(usageFromOpenAI(undefined), null);
  assert.equal(usageFromOpenAI({}), null);
});

test("Anthropic usage: input already excludes cache, cache fields separate", () => {
  const usage = usageFromAnthropic({
    input_tokens: 100,
    output_tokens: 20,
    cache_read_input_tokens: 800,
    cache_creation_input_tokens: 30,
  });
  assert.deepEqual(usage, { input: 100, output: 20, cacheRead: 800, cacheWrite: 30, reasoning: 0 });
});

test("mergeUsage: keeps the maximum of each counter (streamed split usage)", () => {
  const merged = mergeUsage(
    { input: 10, output: 0, cacheRead: 5, cacheWrite: 0, reasoning: 0 },
    { input: 0, output: 42, cacheRead: 0, cacheWrite: 0, reasoning: 0 },
  );
  assert.deepEqual(merged, { input: 10, output: 42, cacheRead: 5, cacheWrite: 0, reasoning: 0 });
});

// ── Stream parsing ─────────────────────────────────────────────────────

test("extractor: OpenAI stream, usage in the final chunk", () => {
  const extractor = createUsageExtractor("stream", "openai-completions");
  const body = sse([
    { model: "gpt-4o-mini", choices: [{ delta: { content: "hi" } }] },
    { model: "gpt-4o-mini", choices: [{ delta: {} }], usage: null },
    { model: "gpt-4o-mini", choices: [], usage: { prompt_tokens: 120, completion_tokens: 30 } },
  ]);
  extractor.push(enc.encode(body));
  const captured = extractor.finish();
  assert.equal(captured.model, "gpt-4o-mini");
  assert.deepEqual(captured.usage, {
    input: 120,
    output: 30,
    cacheRead: 0,
    cacheWrite: 0,
    reasoning: 0,
  });
});

test("extractor: survives chunk boundaries inside a line", () => {
  const extractor = createUsageExtractor("stream", "openai-completions");
  const bytes = enc.encode(
    sse([{ model: "m", choices: [], usage: { prompt_tokens: 7, completion_tokens: 3 } }]),
  );
  // One byte at a time is the worst case a TCP stream can produce.
  for (const byte of bytes) extractor.push(new Uint8Array([byte]));
  assert.equal(extractor.finish().usage?.output, 3);
});

test("extractor: Anthropic message_start + message_delta", () => {
  const extractor = createUsageExtractor("stream", "anthropic-messages");
  extractor.push(
    enc.encode(
      sse([
        {
          type: "message_start",
          message: {
            model: "claude-3-5-sonnet",
            usage: { input_tokens: 900, output_tokens: 1, cache_read_input_tokens: 100 },
          },
        },
        { type: "content_block_delta", delta: { text: "hello" } },
        { type: "message_delta", usage: { output_tokens: 210 } },
        { type: "message_stop" },
      ]),
    ),
  );
  const captured = extractor.finish();
  assert.equal(captured.model, "claude-3-5-sonnet");
  assert.deepEqual(captured.usage, {
    input: 900,
    output: 210,
    cacheRead: 100,
    cacheWrite: 0,
    reasoning: 0,
  });
});

test("extractor: non-streaming JSON body for both protocols", () => {
  const openai = createUsageExtractor("json", "openai-completions");
  openai.push(enc.encode(JSON.stringify({ model: "gpt-4o", usage: { prompt_tokens: 10, completion_tokens: 5 } })));
  assert.equal(openai.finish().usage?.input, 10);

  const anthropic = createUsageExtractor("json", "anthropic-messages");
  anthropic.push(enc.encode(JSON.stringify({ model: "claude", usage: { input_tokens: 11, output_tokens: 6 } })));
  const captured = anthropic.finish();
  assert.equal(captured.usage?.input, 11);
  assert.equal(captured.model, "claude");
});

test("extractor: malformed and oversized bodies never throw", () => {
  const stream = createUsageExtractor("stream", "openai-completions");
  stream.push(enc.encode("data: {broken\n\n"));
  stream.push(enc.encode("data: \u0000\u0001\u0002\n\n"));
  assert.equal(stream.finish().usage, null);

  const json = createUsageExtractor("json", "openai-completions");
  json.push(enc.encode("{not json"));
  assert.equal(json.finish().usage, null);
  assert.equal(json.skipped(), false);

  const huge = createUsageExtractor("json", "openai-completions");
  huge.push(enc.encode("x".repeat(3 * 1024 * 1024)));
  assert.equal(huge.skipped(), true);
  assert.equal(huge.finish().usage, null);
});

// ── Costing ────────────────────────────────────────────────────────────

test("estimateUsd: per-million rates across all four counters", () => {
  const usd = estimateUsd(
    { input: 1_000_000, output: 1_000_000, cacheRead: 1_000_000, cacheWrite: 0, reasoning: 0 },
    { input: 2, output: 8, cacheRead: 0.5, cacheWrite: 3 },
  );
  assert.equal(usd, 10.5);
});

test("estimateUsd: missing cache prices fall back to the input rate", () => {
  const usd = estimateUsd(
    { input: 0, output: 0, cacheRead: 1_000_000, cacheWrite: 1_000_000, reasoning: 0 },
    { input: 3, output: 9 },
  );
  assert.equal(usd, 6);
});

test("estimateUsd: no price means null, never zero", () => {
  assert.equal(estimateUsd({ input: 1, output: 1, cacheRead: 0, cacheWrite: 0, reasoning: 0 }, null), null);
});

test("OpenRouter catalogue: per-token strings become per-million numbers", () => {
  const catalogue = parseOpenRouterCatalogue(
    {
      data: [
        {
          id: "openai/gpt-4o-mini",
          pricing: {
            prompt: "0.00000015",
            completion: "0.0000006",
            input_cache_read: "0.000000075",
          },
        },
        { id: "broken/model" },
        { id: "", pricing: { prompt: "1", completion: "1" } },
      ],
    },
    "test",
  );
  assert.deepEqual(Object.keys(catalogue.models), ["openai/gpt-4o-mini"]);
  assert.equal(catalogue.models["openai/gpt-4o-mini"]?.input, 0.15);
  assert.equal(catalogue.models["openai/gpt-4o-mini"]?.output, 0.6);
  assert.equal(catalogue.models["openai/gpt-4o-mini"]?.cacheRead, 0.075);
  assert.ok(catalogue.fetchedAt);
});

test("lookupPrice: exact, unique suffix, vendor hint, and miss", () => {
  const catalogue = {
    source: "t",
    fetchedAt: null,
    models: {
      "openai/gpt-4o": { input: 2.5, output: 10 },
      "anthropic/claude-3-5-sonnet": { input: 3, output: 15 },
      "openrouter/auto": { input: 1, output: 1 },
      "somevendor/claude-3-5-sonnet": { input: 99, output: 99 },
    },
  };

  assert.equal(lookupPrice(catalogue, "openai/gpt-4o")?.input, 2.5); // exact (case-insensitive)
  assert.equal(lookupPrice(catalogue, "GPT-4O", "https://api.openai.com")?.output, 10); // suffix, unique
  // ambiguous suffix: the provider's host picks the vendor
  assert.equal(
    lookupPrice(catalogue, "claude-3-5-sonnet", "https://api.anthropic.com")?.input,
    3,
  );
  assert.equal(lookupPrice(catalogue, "unknown-model", "https://x.ai"), null);
});

// ── Grouping / day boundaries ──────────────────────────────────────────

test("dayKey: uses the report timezone, not UTC", () => {
  // 2026-01-01T20:00Z is already 2026-01-02 in Bangkok (+7).
  const instant = new Date("2026-01-01T20:00:00Z");
  assert.equal(dayKey(instant, "Asia/Bangkok"), "2026-01-02");
  assert.equal(dayKey(instant, "UTC"), "2026-01-01");
});

test("groupUsage: sums requests, errors, tokens and unpriced calls", () => {
  const entry = (over: Partial<UsageEntry>): UsageEntry => ({
    ts: "2026-01-01T00:00:00Z",
    day: "2026-01-01",
    target: "ai-sandbox",
    provider: "openrouter",
    model: "openai/gpt-4o",
    mode: "stream",
    status: 200,
    durationMs: 10,
    input: 100,
    output: 50,
    cacheRead: 0,
    cacheWrite: 0,
    reasoning: 0,
    usd: 0.001,
    pricing: "catalogue",
    usageKnown: true,
    ...over,
  });

  const buckets = groupUsage(
    [
      entry({}),
      entry({ status: 500, usd: null, pricing: null }),
      entry({ model: "other-model" }),
    ],
    (e) => e.model,
  );
  const top = buckets[0]!;
  assert.equal(top.key, "openai/gpt-4o");
  assert.equal(top.requests, 2);
  assert.equal(top.errors, 1);
  assert.equal(top.tokens, 300);
  assert.equal(top.unpricedRequests, 1);
  assert.equal(Math.round(top.usd * 1000) / 1000, 0.001);

  const bucket = addToBucket(emptyBucket("x"), entry({}));
  assert.equal(bucket.requests, 1);
});

// ── Request shaping ────────────────────────────────────────────────────

test("withStreamUsage: adds include_usage for OpenAI-compatible streaming", () => {
  const raw = enc.encode(JSON.stringify({ model: "gpt-4o", stream: true })).buffer;
  const shaped = withStreamUsage(raw, "openai-completions");
  const parsed = JSON.parse(new TextDecoder().decode(shaped.body)) as Record<string, unknown>;
  assert.equal(shaped.model, "gpt-4o");
  assert.deepEqual(parsed.stream_options, { include_usage: true });
  assert.equal(parsed.stream, true);
});

test("withStreamUsage: leaves non-streaming, Anthropic and JSON-less bodies alone", () => {
  const nonStream = enc.encode(JSON.stringify({ model: "m", stream: false })).buffer;
  assert.deepEqual(withStreamUsage(nonStream, "openai-completions").body, new Uint8Array(nonStream));

  const anthropic = enc.encode(JSON.stringify({ model: "claude", stream: true })).buffer;
  assert.deepEqual(withStreamUsage(anthropic, "anthropic-messages").body, new Uint8Array(anthropic));

  const notJson = enc.encode("plain-text").buffer;
  assert.deepEqual(withStreamUsage(notJson, "openai-completions").body, new Uint8Array(notJson));

  const raw = enc.encode(JSON.stringify({ stream: true })).buffer;
  assert.equal(withStreamUsage(raw, "openai-completions", false).body.length, raw.byteLength);
});

test("withStreamUsage: an existing stream_options block is preserved", () => {
  const raw = enc.encode(
    JSON.stringify({ stream: true, stream_options: { include_usage: false, foo: 1 } }),
  ).buffer;
  const parsed = JSON.parse(new TextDecoder().decode(withStreamUsage(raw, "openai-completions").body)) as {
    stream_options: Record<string, unknown>;
  };
  assert.deepEqual(parsed.stream_options, { include_usage: true, foo: 1 });
});

test("model names are compared across vendor spellings", () => {
  assert.equal(normalizeModelName("GPT-4o"), "gpt-4o");
  assert.equal(normalizeModelName("claude-3.5-sonnet"), "claude-3-5-sonnet");
  assert.equal(normalizeModelName("meta-llama/Llama-3.3_70B"), "meta-llama-llama-3-3-70b");
  assert.equal(normalizeModelName("openai/gpt-4o:batch"), "openai-gpt-4o");

  // date/build tails are the same model…
  assert.equal(sameModelFamily("gpt-4o", "gpt-4o-2024-08-06"), true);
  assert.equal(sameModelFamily("gemini-2-0-flash", "gemini-2-0-flash-001"), true);
  assert.equal(sameModelFamily("mistral-large", "mistral-large-2411"), true);
  assert.equal(sameModelFamily("claude-sonnet-4", "claude-sonnet-4-6"), false); // different model
  assert.equal(sameModelFamily("llama-3-3-70b", "llama-3-3-70b-instruct"), false);
  assert.equal(sameModelFamily("gpt-4", "gpt-4o"), false);
});

test("lookupPrice: provider spelling differences still find the catalogue price", () => {
  const catalogue = {
    source: "t",
    fetchedAt: null,
    models: {
      "anthropic/claude-3.5-sonnet": { input: 3, output: 15 },
      "google/gemini-2.0-flash-001": { input: 0.1, output: 0.4 },
      "mistralai/mistral-large-2512": { input: 2, output: 6 },
      "openai/gpt-4o": { input: 2.5, output: 10 },
      "openai/gpt-4": { input: 30, output: 60 },
    },
  };

  // `-latest` and dot/dash differences
  assert.equal(
    lookupPrice(catalogue, "claude-3-5-sonnet-latest", "https://api.anthropic.com")?.input,
    3,
  );
  // build suffix on the catalogue side
  assert.equal(lookupPrice(catalogue, "gemini-2.0-flash")?.input, 0.1);
  // build suffix on our side
  assert.equal(lookupPrice(catalogue, "gpt-4o-2024-08-06", "https://api.openai.com")?.input, 2.5);
  // exact name wins over a family match (gpt-4 must not take gpt-4o's price)
  assert.equal(lookupPrice(catalogue, "gpt-4", "https://api.openai.com")?.input, 30);
  // no family, no price
  assert.equal(lookupPrice(catalogue, "llama-3-3-70b-instruct"), null);
});
