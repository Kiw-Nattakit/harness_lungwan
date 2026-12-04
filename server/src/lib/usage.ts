/**
 * Token accounting for the AI proxy (docs/USAGE.md).
 *
 * WHERE THE NUMBERS COME FROM — every provider reports usage in the response it
 * sends back, and every response passes through `/api/ai/:providerId/*`:
 *
 *   OpenAI-compatible, non-stream  → body.usage
 *   OpenAI-compatible, stream      → final chunk's usage, but ONLY when the
 *                                    request asked for `stream_options.include_usage`
 *                                    (the proxy adds it — see routes/ai-proxy.ts)
 *   Anthropic, stream              → message_start.usage + message_delta.usage
 *   Anthropic, non-stream          → body.usage
 *
 * Nothing is estimated from the request: the counters are what the provider
 * billed for. Cost is computed separately from a price catalogue.
 *
 * Pure module: no fs, no fetch, so parsing/costing is unit-testable.
 */

export type UsageCounts = {
  /** Non-cached input tokens (Anthropic semantics; OpenAI's prompt total minus cached). */
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  /** Subset of output, informational only — already included in `output`. */
  reasoning: number;
};

export const ZERO_USAGE: UsageCounts = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  reasoning: 0,
};

export function totalTokens(usage: UsageCounts): number {
  return usage.input + usage.output + usage.cacheRead + usage.cacheWrite;
}

/** USD per million tokens. */
export type ModelPrice = {
  input: number;
  output: number;
  cacheRead?: number;
  cacheWrite?: number;
};

export type CapturedUsage = { usage: UsageCounts | null; model: string | null };

const MAX_STREAM_BUFFER = 256 * 1024;
const MAX_JSON_BODY = 2 * 1024 * 1024;

function num(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
}

function pick(record: unknown, key: string): unknown {
  return record && typeof record === "object" ? (record as Record<string, unknown>)[key] : undefined;
}

/**
 * OpenAI-compatible usage block.
 *
 * `prompt_tokens` INCLUDES cached tokens, so the cached part is subtracted to
 * keep one canonical shape for costing (input + cacheRead + cacheWrite).
 */
export function usageFromOpenAI(raw: unknown): UsageCounts | null {
  const usage = raw ?? null;
  if (!usage || typeof usage !== "object") return null;
  const prompt = num(pick(usage, "prompt_tokens"));
  const completion = num(pick(usage, "completion_tokens"));
  const details = pick(usage, "prompt_tokens_details");
  const completionDetails = pick(usage, "completion_tokens_details");
  const cached =
    num(pick(details, "cached_tokens")) ||
    num(pick(usage, "prompt_cache_hit_tokens")) ||
    num(pick(usage, "cache_read_input_tokens"));
  const cacheWrite = num(pick(details, "cache_write_tokens"));
  const reasoning = num(pick(completionDetails, "reasoning_tokens"));

  if (prompt === 0 && completion === 0 && cached === 0) return null;
  return {
    input: Math.max(0, prompt - cached),
    output: completion,
    cacheRead: cached,
    cacheWrite,
    reasoning,
  };
}

/** Anthropic usage block (input_tokens already EXCLUDES cache read/write). */
export function usageFromAnthropic(raw: unknown): UsageCounts | null {
  if (!raw || typeof raw !== "object") return null;
  const input = num(pick(raw, "input_tokens"));
  const output = num(pick(raw, "output_tokens"));
  const cacheRead = num(pick(raw, "cache_read_input_tokens"));
  const cacheWrite = num(pick(raw, "cache_creation_input_tokens"));
  if (input === 0 && output === 0 && cacheRead === 0 && cacheWrite === 0) return null;
  return { input, output, cacheRead, cacheWrite, reasoning: 0 };
}

/**
 * Anthropic streams split usage over two events: `message_start` carries the
 * input side, `message_delta` the final output count. Merging by max handles
 * both, and repeated `message_delta` frames stay monotonic.
 */
export function mergeUsage(a: UsageCounts | null, b: UsageCounts | null): UsageCounts | null {
  if (!a) return b;
  if (!b) return a;
  return {
    input: Math.max(a.input, b.input),
    output: Math.max(a.output, b.output),
    cacheRead: Math.max(a.cacheRead, b.cacheRead),
    cacheWrite: Math.max(a.cacheWrite, b.cacheWrite),
    reasoning: Math.max(a.reasoning, b.reasoning),
  };
}

/** One record of either protocol, stream frame or full body. */
export function usageFromRecord(record: unknown, protocol: ProviderProtocol): CapturedUsage {
  const type = pick(record, "type");

  if (protocol === "anthropic-messages") {
    if (type === "message_start") {
      const message = pick(record, "message");
      return {
        usage: usageFromAnthropic(pick(message, "usage")),
        model: typeof pick(message, "model") === "string" ? (pick(message, "model") as string) : null,
      };
    }
    if (type === "message_delta") {
      return { usage: usageFromAnthropic(pick(record, "usage")), model: null };
    }
    // non-streaming body
    return {
      usage: usageFromAnthropic(pick(record, "usage")),
      model: typeof pick(record, "model") === "string" ? (pick(record, "model") as string) : null,
    };
  }

  return {
    usage: usageFromOpenAI(pick(record, "usage")),
    model:
      typeof pick(record, "model") === "string" ? (pick(record, "model") as string) : null,
  };
}

export type ProviderProtocol = "openai-completions" | "anthropic-messages";

/**
 * Incremental parser for one response body.
 *
 * `push()` is called with the bytes on their way to the browser, so it must
 * never throw or buffer without bound. `finish()` returns whatever was seen.
 */
export type UsageExtractor = {
  push(chunk: Uint8Array): void;
  finish(): CapturedUsage;
  /** True when the body was larger than the parser is willing to buffer. */
  skipped(): boolean;
};

export function createUsageExtractor(
  mode: "stream" | "json" | "none",
  protocol: ProviderProtocol,
): UsageExtractor {
  let usage: UsageCounts | null = null;
  let model: string | null = null;
  let buffer = "";
  let truncated = false;
  const decoder = new TextDecoder();

  const absorb = (record: unknown) => {
    const captured = usageFromRecord(record, protocol);
    usage = mergeUsage(usage, captured.usage);
    if (captured.model) model = captured.model;
  };

  const parseLine = (line: string) => {
    let text = line.trim();
    if (!text || text.startsWith(":")) return;
    if (text.startsWith("data:")) text = text.slice(5).trim();
    if (!text || text === "[DONE]" || text === "event") return;
    try {
      absorb(JSON.parse(text));
    } catch {
      /* keep-alive comments, provider preambles, partial frames */
    }
  };

  return {
    push(chunk) {
      if (mode === "none" || truncated) return;
      try {
        if (mode === "stream") {
          buffer += decoder.decode(chunk, { stream: true });
          for (;;) {
            const nl = buffer.indexOf("\n");
            if (nl < 0) break;
            const line = buffer.slice(0, nl);
            buffer = buffer.slice(nl + 1);
            parseLine(line);
          }
          // A provider that never sends a newline must not grow this buffer.
          if (buffer.length > MAX_STREAM_BUFFER) {
            buffer = "";
            truncated = true;
          }
        } else {
          buffer += decoder.decode(chunk, { stream: true });
          if (buffer.length > MAX_JSON_BODY) {
            buffer = "";
            truncated = true;
          }
        }
      } catch {
        truncated = true;
      }
    },

    finish() {
      try {
        if (mode === "stream" && buffer) parseLine(buffer);
        if (mode === "json" && buffer) absorb(JSON.parse(buffer));
      } catch {
        /* a body we cannot parse simply yields no usage */
      }
      buffer = "";
      return { usage, model };
    },

    skipped: () => truncated,
  };
}

// ── Costing ────────────────────────────────────────────────────────────

/**
 * Estimated spend in USD.
 *
 * `cacheRead`/`cacheWrite` fall back to the input rate when the catalogue has no
 * separate price: over-reporting slightly is better than showing a call as free.
 */
export function estimateUsd(usage: UsageCounts, price: ModelPrice | null): number | null {
  if (!price) return null;
  const perM = (tokens: number, rate: number) => (tokens / 1_000_000) * rate;
  const cacheRead = price.cacheRead ?? price.input;
  const cacheWrite = price.cacheWrite ?? price.input;
  const usd =
    perM(usage.input, price.input) +
    perM(usage.cacheRead, cacheRead) +
    perM(usage.cacheWrite, cacheWrite) +
    perM(usage.output, price.output);
  return Math.round(usd * 1e6) / 1e6;
}

// ── Price catalogue ────────────────────────────────────────────────────

export type PriceCatalogue = {
  source: string;
  fetchedAt: string | null;
  /** Key: lower-cased catalogue model id (e.g. `openai/gpt-4o`). */
  models: Record<string, ModelPrice>;
};

export const EMPTY_CATALOGUE: PriceCatalogue = {
  source: "",
  fetchedAt: null,
  models: {},
};

/** Prices arrive per token; everything in this repo is per million. */
function perTokenToPerMillion(value: unknown): number | null {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.round(n * 1e6 * 1e6) / 1e6;
}

/** Parse OpenRouter's `/api/v1/models` payload. */
export function parseOpenRouterCatalogue(body: unknown, source: string): PriceCatalogue {
  const data = pick(body, "data");
  const models: Record<string, ModelPrice> = {};
  if (!Array.isArray(data)) return { source, fetchedAt: new Date().toISOString(), models };

  for (const entry of data) {
    if (!entry || typeof entry !== "object") continue;
    const id = typeof pick(entry, "id") === "string" ? (pick(entry, "id") as string) : "";
    if (!id) continue;
    const pricing = pick(entry, "pricing");
    const input = perTokenToPerMillion(pick(pricing, "prompt"));
    const output = perTokenToPerMillion(pick(pricing, "completion"));
    if (input === null || output === null) continue;
    const cacheRead = perTokenToPerMillion(pick(pricing, "input_cache_read"));
    const cacheWrite = perTokenToPerMillion(pick(pricing, "input_cache_write"));
    models[id.toLowerCase()] = {
      input,
      output,
      ...(cacheRead !== null ? { cacheRead } : {}),
      ...(cacheWrite !== null ? { cacheWrite } : {}),
    };
  }
  return { source, fetchedAt: new Date().toISOString(), models };
}

/** Base-URL host → OpenRouter vendor prefix, so `claude-x` finds `anthropic/claude-x`. */
const VENDOR_HINTS: { match: RegExp; vendor: string }[] = [
  { match: /anthropic\.com/i, vendor: "anthropic" },
  { match: /openai\.com/i, vendor: "openai" },
  { match: /deepseek\.com/i, vendor: "deepseek" },
  { match: /googleapis\.com|generativelanguage/i, vendor: "google" },
  { match: /groq\.com/i, vendor: "groq" },
  { match: /mistral\.ai/i, vendor: "mistralai" },
  { match: /x\.ai/i, vendor: "x-ai" },
  { match: /moonshot/i, vendor: "moonshotai" },
  { match: /alibaba|dashscope/i, vendor: "qwen" },
];

export function vendorHint(baseUrl: string): string | null {
  for (const hint of VENDOR_HINTS) {
    if (hint.match.test(baseUrl)) return hint.vendor;
  }
  return null;
}

/** Lower-case, separator-insensitive form of a model name. */
export function normalizeModelName(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[:@].*$/, "") // OpenRouter variants: :batch, :free, :extended
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/**
 * A trailing segment that only says *when* (or which build) a model is — safe to
 * ignore when comparing. Deliberately conservative: a single digit (`-4` vs `-6`)
 * is NOT a version tail, because those are genuinely different models at
 * different prices.
 */
const VERSION_TAIL =
  /^(latest|preview|v\d{1,3}|\d{3}|\d{4}|\d{6}|\d{8}|\d{4}-\d{2}-\d{2})(-(latest|preview|v\d{1,3}|\d{3}|\d{4}|\d{6}|\d{8}))*$/;

function stripLatest(name: string): string {
  return name.replace(/-latest$/, "");
}

/** `a` and `b` are the same model up to a date/build suffix. */
export function sameModelFamily(a: string, b: string): boolean {
  if (a === b) return true;
  if (a.startsWith(`${b}-`) && VERSION_TAIL.test(a.slice(b.length + 1))) return true;
  if (b.startsWith(`${a}-`) && VERSION_TAIL.test(b.slice(a.length + 1))) return true;
  return false;
}

/**
 * Find a price for `modelId`.
 *
 * Provider catalogues and OpenRouter do not agree on model names: a vendor says
 * `claude-3-5-sonnet-latest`, the catalogue says `anthropic/claude-3.5-sonnet`;
 * `gemini-2.0-flash` is `google/gemini-2.0-flash-001`. So matching is:
 *
 * 1. exact catalogue id (`gpt-4o-mini`, `openai/gpt-4o-mini`)
 * 2. same name after normalising separators, `-latest`, and date/build tails
 * 3. when several vendors match, prefer the one the provider's baseUrl implies
 *
 * Anything else returns null — the report then shows tokens without dollars
 * rather than guessing a price.
 */
export function lookupPrice(
  catalogue: PriceCatalogue,
  modelId: string,
  baseUrl = "",
): ModelPrice | null {
  const id = modelId.trim().toLowerCase();
  if (!id) return null;

  const exact = catalogue.models[id];
  if (exact) return exact;

  const want = stripLatest(normalizeModelName(id));
  if (!want) return null;
  const vendor = vendorHint(baseUrl);

  let best: { price: ModelPrice; score: number } | null = null;
  for (const [key, price] of Object.entries(catalogue.models)) {
    const slash = key.lastIndexOf("/");
    const keyVendor = slash > 0 ? key.slice(0, slash) : "";
    const modelPart = stripLatest(normalizeModelName(slash >= 0 ? key.slice(slash + 1) : key));
    if (!modelPart) continue;

    const closeness = modelPart === want ? 2 : sameModelFamily(modelPart, want) ? 1 : 0;
    if (closeness === 0) continue;

    // Vendor agreement breaks ties; the longer (more specific) name wins next.
    const score = closeness + (vendor && keyVendor === vendor ? 0.5 : 0) + modelPart.length / 1000;
    if (!best || score > best.score) best = { price, score };
  }
  return best?.price ?? null;
}

// ── Day bucketing ──────────────────────────────────────────────────────

/**
 * `YYYY-MM-DD` in the report timezone. `en-CA` is the locale that formats ISO
 * order; the timeZone option is what actually applies the offset.
 */
/** Day boundary used for grouping: the operator's timezone, not UTC. */
export function reportTimeZone(): string {
  return process.env.USAGE_TZ ?? "Asia/Bangkok";
}

export function dayKey(date: Date, timeZone: string = reportTimeZone()): string {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(date);
  } catch {
    return date.toISOString().slice(0, 10);
  }
}

export type UsageEntry = {
  /** ISO timestamp of when the response finished. */
  ts: string;
  /** `YYYY-MM-DD` in the report timezone, precomputed for cheap grouping. */
  day: string;
  target: string;
  provider: string;
  model: string;
  mode: "stream" | "json" | "none";
  status: number;
  durationMs: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  reasoning: number;
  /** null when no catalogue price matched — the tokens are still counted. */
  usd: number | null;
  /** Where the price came from, for the report's "unpriced" hint. */
  pricing: "manual" | "catalogue" | null;
  /**
   * False when the provider returned no `usage` at all. Kept explicit so a
   * missing counter is never displayed as "used 0 tokens for free".
   */
  usageKnown: boolean;
};

export type UsageBucket = {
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

export function emptyBucket(key: string): UsageBucket {
  return {
    key,
    requests: 0,
    errors: 0,
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    tokens: 0,
    usd: 0,
    unpricedRequests: 0,
  };
}

export function addToBucket(bucket: UsageBucket, entry: UsageEntry): UsageBucket {
  bucket.requests += 1;
  if (entry.status >= 400) bucket.errors += 1;
  bucket.input += entry.input;
  bucket.output += entry.output;
  bucket.cacheRead += entry.cacheRead;
  bucket.cacheWrite += entry.cacheWrite;
  bucket.tokens += entry.input + entry.output + entry.cacheRead + entry.cacheWrite;
  if (entry.usd === null) bucket.unpricedRequests += 1;
  else bucket.usd += entry.usd;
  return bucket;
}

/** Group entries into buckets keyed by the given field. */
export function groupUsage(
  entries: UsageEntry[],
  key: (entry: UsageEntry) => string,
): UsageBucket[] {
  const map = new Map<string, UsageBucket>();
  for (const entry of entries) {
    const k = key(entry);
    const bucket = map.get(k) ?? emptyBucket(k);
    addToBucket(bucket, entry);
    map.set(k, bucket);
  }
  return [...map.values()].sort((a, b) => b.tokens - a.tokens);
}
