/**
 * AI proxy + provider store tests.
 *
 * Everything here is pure: no network, no Docker, no pi binary. The rules under
 * test are the ones that keep a real key out of a container, so they are worth
 * asserting rather than eyeballing.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  callerToken,
  modelsUrl,
  responseHeaders,
  upstreamHeaders,
  upstreamUrl,
} from "../src/lib/ai-forward.ts";
import {
  ensureToken,
  maskKey,
  mergeModelsJson,
  ProviderError,
  renderPiModels,
  targetForToken,
  toPublic,
  validateBaseUrl,
  validateProviderInput,
  type Provider,
} from "../src/lib/providers.ts";

function useTempStore(): void {
  const dir = mkdtempSync(join(tmpdir(), "harness-providers-"));
  process.env.PROVIDERS_FILE = join(dir, "providers.json");
  process.env.AI_PROXY_BASE_URL = "http://harness-web:2001";
}

const OPENAI: Provider = {
  id: "openai",
  label: "OpenAI",
  type: "openai-completions",
  baseUrl: "https://api.openai.com/v1",
  apiKey: "sk-real-secret",
  models: [{ id: "gpt-4o", name: "GPT-4o" }],
  enabled: true,
};

const ANTHROPIC: Provider = {
  id: "anthropic",
  label: "Anthropic",
  type: "anthropic-messages",
  baseUrl: "https://api.anthropic.com",
  apiKey: "sk-ant-real-secret",
  models: [{ id: "claude-sonnet-4-20250514", contextWindow: 200000 }],
  enabled: true,
};

// ── upstream URL ───────────────────────────────────────────────────────

test("upstreamUrl keeps the provider path prefix and appends pi's suffix", () => {
  assert.equal(
    upstreamUrl("https://openrouter.ai/api/v1", "/chat/completions"),
    "https://openrouter.ai/api/v1/chat/completions",
  );
  assert.equal(
    upstreamUrl("https://api.anthropic.com", "/v1/messages"),
    "https://api.anthropic.com/v1/messages",
  );
  assert.equal(
    upstreamUrl("http://192.168.1.5:11434/v1/", "chat/completions", "?x=1"),
    "http://192.168.1.5:11434/v1/chat/completions?x=1",
  );
});

test("upstreamUrl is derived from config only — a traversal-looking path cannot escape the prefix", () => {
  // The origin/prefix is fixed by the operator's baseUrl; only the suffix comes
  // from the request, and it is appended, never resolved against.
  const url = upstreamUrl("https://api.openai.com/v1", "/../../evil");
  assert.ok(url.startsWith("https://api.openai.com/v1/"));
});

// ── header rewriting (the credential boundary) ─────────────────────────

test("openai-completions: placeholder is replaced by a Bearer key; x-api-key is dropped", () => {
  const incoming = new Headers({
    authorization: "Bearer hx_placeholder",
    "x-api-key": "hx_placeholder",
    "content-type": "application/json",
    host: "harness-web:2001",
  });
  const out = upstreamHeaders(OPENAI, incoming);
  assert.equal(out.get("authorization"), "Bearer sk-real-secret");
  assert.equal(out.get("x-api-key"), null);
  assert.equal(out.get("content-type"), "application/json");
  assert.equal(out.get("host"), null);
});

test("anthropic-messages: x-api-key is set, bearer is dropped, version defaulted", () => {
  const incoming = new Headers({
    authorization: "Bearer hx_placeholder",
    "x-api-key": "hx_placeholder",
    "content-type": "application/json",
  });
  const out = upstreamHeaders(ANTHROPIC, incoming);
  assert.equal(out.get("x-api-key"), "sk-ant-real-secret");
  assert.equal(out.get("authorization"), null);
  assert.equal(out.get("anthropic-version"), "2023-06-01");
});

test("an explicit anthropic-version from the client is preserved", () => {
  const out = upstreamHeaders(ANTHROPIC, new Headers({ "anthropic-version": "2024-01-01" }));
  assert.equal(out.get("anthropic-version"), "2024-01-01");
});

test("the placeholder token never survives into the upstream request", () => {
  const placeholder = "hx_0123456789abcdef";
  for (const provider of [OPENAI, ANTHROPIC]) {
    const out = upstreamHeaders(provider, new Headers({ authorization: `Bearer ${placeholder}` }));
    const dump = [...out.entries()].map(([k, v]) => `${k}: ${v}`).join("\n");
    assert.ok(!dump.includes(placeholder), `${provider.id} leaked the placeholder`);
  }
});

test("response headers drop length/encoding so the streamed body is not mangled", () => {
  const out = responseHeaders(
    new Headers({
      "content-type": "text/event-stream",
      "content-encoding": "gzip",
      "content-length": "123",
      "set-cookie": "a=b",
    }),
  );
  assert.equal(out.get("content-type"), "text/event-stream");
  assert.equal(out.get("content-encoding"), null);
  assert.equal(out.get("content-length"), null);
  assert.equal(out.get("set-cookie"), null);
});

// ── caller token ───────────────────────────────────────────────────────

test("callerToken accepts both auth styles", () => {
  assert.equal(callerToken(new Headers({ authorization: "Bearer abc" })), "abc");
  assert.equal(callerToken(new Headers({ "x-api-key": "hx_1" })), "hx_1");
  assert.equal(callerToken(new Headers()), null);
  assert.equal(callerToken(new Headers({ authorization: "Basic zzz" })), null);
});

test("modelsUrl handles both baseUrl shapes", () => {
  assert.equal(modelsUrl("https://api.anthropic.com"), "https://api.anthropic.com/v1/models");
  assert.equal(modelsUrl("https://openrouter.ai/api/v1"), "https://openrouter.ai/api/v1/models");
});

// ── validation ─────────────────────────────────────────────────────────

test("validateProviderInput accepts a normal provider", () => {
  const provider = validateProviderInput({
    id: "OpenRouter",
    label: "OpenRouter",
    type: "openai-completions",
    baseUrl: "https://openrouter.ai/api/v1/",
    apiKey: "sk-or-xxx",
    models: ["a/b", { id: "c/d", contextWindow: 128000 }],
    enabled: true,
  });
  assert.equal(provider.id, "openrouter", "id is lowercased");
  assert.equal(provider.baseUrl, "https://openrouter.ai/api/v1", "trailing slash trimmed");
  assert.equal(provider.models.length, 2);
  assert.equal(provider.models[1]?.contextWindow, 128000);
});

test("validateProviderInput rejects dangerous or malformed input", () => {
  const base = {
    id: "ok",
    type: "openai-completions",
    baseUrl: "https://x.test/v1",
    apiKey: "sk-1",
  };
  assert.throws(() => validateProviderInput({ ...base, id: "Bad Id" }), ProviderError);
  assert.throws(() => validateProviderInput({ ...base, id: "-lead" }), ProviderError);
  assert.throws(() => validateProviderInput({ ...base, type: "graphql" }), ProviderError);
  assert.throws(() => validateProviderInput({ ...base, apiKey: "" }), ProviderError);
  assert.throws(() => validateProviderInput({ ...base, apiKey: "a\nb" }), ProviderError);
  assert.throws(() => validateProviderInput({ ...base, baseUrl: "file:///etc/passwd" }), ProviderError);
  assert.throws(() => validateProviderInput({ ...base, baseUrl: "https://u:p@x.test" }), ProviderError);
});

test("validateBaseUrl rejects non-absolute and non-http urls", () => {
  assert.throws(() => validateBaseUrl("not a url"), ProviderError);
  assert.throws(() => validateBaseUrl("ftp://x.test"), ProviderError);
  assert.equal(validateBaseUrl("http://x.test/v1///"), "http://x.test/v1");
});

test("models are deduped and bounded", () => {
  const provider = validateProviderInput({
    id: "p",
    type: "openai-completions",
    baseUrl: "https://x.test",
    apiKey: "k",
    models: [{ id: "m" }, { id: "m" }, { id: "" }, "n"],
  });
  assert.deepEqual(
    provider.models.map((m) => m.id),
    ["m", "n"],
  );
});

// ── masking ────────────────────────────────────────────────────────────

test("toPublic never exposes the key", () => {
  const view = toPublic(OPENAI);
  assert.equal(view.hasKey, true);
  assert.equal(view.apiKeyPreview, "sk-r…cret");
  assert.ok(!JSON.stringify(view).includes("sk-real-secret"));
});

test("maskKey keeps only 4+4 characters", () => {
  assert.equal(maskKey("sk-ant-api03-abcdefghij"), "sk-a…ghij");
  assert.equal(maskKey("short"), "••••");
});

// ── tokens ─────────────────────────────────────────────────────────────

test("ensureToken is stable per target and maps back", () => {
  useTempStore();
  const token = ensureToken("ai-sandbox");
  assert.match(token, /^hx_[0-9a-f]{48}$/);
  assert.equal(ensureToken("ai-sandbox"), token, "same target keeps its token");
  assert.notEqual(ensureToken("other"), token, "different targets differ");
  assert.equal(targetForToken(token), "ai-sandbox");
  assert.equal(targetForToken("hx_nope"), null);
  assert.equal(targetForToken(undefined), null);
});

// ── what the container receives ────────────────────────────────────────

test("renderPiModels hands out placeholders only, and points at the proxy", () => {
  useTempStore();
  const token = ensureToken("ai-sandbox");
  const rendered = renderPiModels([OPENAI, ANTHROPIC], token);
  const json = JSON.stringify(rendered);

  // The real keys must not appear anywhere in what a container can read.
  assert.ok(!json.includes("sk-real-secret"));
  assert.ok(!json.includes("sk-ant-real-secret"));
  assert.ok(json.includes(token));

  const openai = rendered.providers["hx-openai"];
  assert.equal(openai?.apiKey, token);
  assert.equal(openai?.baseUrl, "http://harness-web:2001/api/ai/openai");
  assert.equal(openai?.api, "openai-completions");
  assert.equal(rendered.providers["hx-anthropic"]?.api, "anthropic-messages");
});

test("renderPiModels skips disabled providers and providers without models", () => {
  useTempStore();
  const rendered = renderPiModels(
    [
      { ...OPENAI, enabled: false },
      { ...ANTHROPIC, models: [] },
    ],
    "hx_t",
  );
  assert.deepEqual(rendered.providers, {});
});

test("mergeModelsJson replaces our entries and preserves the operator's", () => {
  const existing = {
    providers: {
      "hx-old": { baseUrl: "stale" },
      mine: { baseUrl: "https://mine.test/v1", api: "openai-completions" },
    },
    somethingElse: 1,
  };
  const merged = mergeModelsJson(existing, { "hx-openai": { baseUrl: "new" } });
  const providers = merged.providers as Record<string, unknown>;
  assert.equal(providers["hx-old"], undefined, "stale harness entry removed");
  assert.deepEqual(providers.mine, { baseUrl: "https://mine.test/v1", api: "openai-completions" });
  assert.deepEqual(providers["hx-openai"], { baseUrl: "new" });
  assert.equal(merged.somethingElse, 1, "unrelated keys preserved");
});

test("mergeModelsJson tolerates a missing or malformed file", () => {
  assert.deepEqual(mergeModelsJson(undefined, { a: 1 }).providers, { a: 1 });
  assert.deepEqual(mergeModelsJson([1, 2], { a: 1 }).providers, { a: 1 });
});

test("provider-level context window reaches models.json for every model", () => {
  useTempStore();
  const rendered = renderPiModels(
    [
      {
        ...OPENAI,
        models: [{ id: "m-1" }, { id: "m-2", contextWindow: 32000 }],
        contextWindow: 1_000_000,
        maxTokens: 8192,
      },
    ],
    "hx_t",
  );
  const models = rendered.providers["hx-openai"]?.models as Record<string, unknown>[];
  assert.deepEqual(models[0], { id: "m-1", contextWindow: 1_000_000, maxTokens: 8192 });
  // A per-model value still wins.
  assert.deepEqual(models[1], { id: "m-2", contextWindow: 32000, maxTokens: 8192 });
});

test("validateProviderInput clamps and accepts context limits", () => {
  const base = { id: "p1", type: "openai-completions", baseUrl: "https://x.test", apiKey: "k" };
  const provider = validateProviderInput({ ...base, contextWindow: 1_000_000, maxTokens: 8192 });
  assert.equal(provider.contextWindow, 1_000_000);
  assert.equal(provider.maxTokens, 8192);

  // Out of range values are clamped, not rejected.
  const clamped = validateProviderInput({ ...base, contextWindow: 999_999_999, maxTokens: 1 });
  assert.equal(clamped.contextWindow, 8_000_000);
  assert.equal(clamped.maxTokens, 256);

  // Absent/garbage → omitted so pi keeps its own default.
  assert.equal(validateProviderInput(base).contextWindow, undefined);
  assert.equal(validateProviderInput({ ...base, contextWindow: "abc" }).maxTokens, undefined);
});

test("provider validation keeps a manual cost and drops a useless one", () => {
  const provider = validateProviderInput({
    id: "p",
    label: "P",
    type: "openai-completions",
    baseUrl: "https://api.example.com/v1",
    apiKey: "sk-test",
    enabled: true,
    models: [
      { id: "with-cost", cost: { input: 1, output: 4, cacheRead: 0.25 } },
      { id: "half-cost", cost: { input: 1 } },
      { id: "negative", cost: { input: -1, output: 2 } },
    ],
  });
  assert.deepEqual(provider.models[0]?.cost, { input: 1, output: 4, cacheRead: 0.25 });
  assert.equal(provider.models[1]?.cost, undefined);
  assert.equal(provider.models[2]?.cost, undefined);
});

test("models.json carries the same cost pi should show", () => {
  const provider = validateProviderInput({
    id: "p",
    label: "P",
    type: "openai-completions",
    baseUrl: "https://api.example.com/v1",
    apiKey: "sk-test",
    enabled: true,
    models: [{ id: "m" }, { id: "manual", cost: { input: 3, output: 9 } }],
  });

  const rendered = renderPiModels([provider], "hx_token", (model) =>
    model.id === "m" ? { input: 0.15, output: 0.6, cacheRead: 0.075 } : null,
  );
  const models = rendered.providers["hx-p"]?.models ?? [];
  assert.deepEqual(models[0]?.cost, { input: 0.15, output: 0.6, cacheRead: 0.075, cacheWrite: 0 });
  // the manual price wins over the catalogue and fills the cache prices
  assert.deepEqual(models[1]?.cost, { input: 3, output: 9, cacheRead: 0, cacheWrite: 0 });
});

test("models.json omits cost entirely when nothing can price the model", () => {
  const provider = validateProviderInput({
    id: "p",
    label: "P",
    type: "openai-completions",
    baseUrl: "https://api.example.com/v1",
    apiKey: "sk-test",
    enabled: true,
    models: [{ id: "unknown-model" }],
  });
  const rendered = renderPiModels([provider], "hx_token");
  assert.equal(rendered.providers["hx-p"]?.models[0]?.cost, undefined);
});
