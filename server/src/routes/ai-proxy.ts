/**
 * AI proxy — /api/ai/:providerId/*
 *
 * The one place a real API key is attached to an outbound request. pi inside a
 * target container is configured with `baseUrl = <proxy>/api/ai/<id>` and a
 * placeholder token, so:
 *
 *   - the real key never enters the container,
 *   - the container cannot read it from env, files, /proc, or a session log,
 *   - prompt injection can at most leak the placeholder, which is useless
 *     outside this network.
 *
 * Responses are streamed through untouched (SSE), so `pi` sees normal
 * provider behaviour including token-by-token output.
 *
 * Because every model call of every container passes through here, this is also
 * where token accounting happens (docs/USAGE.md): the body is tee'd through a
 * parser that reads the provider's own `usage` counters and never alters a byte
 * of what goes to the browser.
 */

import type { Context } from "hono";

import {
  callerToken,
  responseHeaders,
  upstreamHeaders,
  upstreamUrl,
  withStreamUsage,
} from "../lib/ai-forward.ts";
import { priceForModel, readCatalogue } from "../lib/pricing.ts";
import { getProvider, targetForToken, type Provider } from "../lib/providers.ts";
import {
  createUsageExtractor,
  dayKey,
  estimateUsd,
  type CapturedUsage,
  type ProviderProtocol,
  type UsageExtractor,
} from "../lib/usage.ts";
import { appendUsage } from "../lib/usage-store.ts";

const UPSTREAM_TIMEOUT_MS = 15 * 60 * 1000;
/** Ask OpenAI-compatible providers to include `usage` in streaming responses. */
const STREAM_USAGE = process.env.AI_STREAM_USAGE !== "0";

export async function proxyAiRequest(c: Context, providerId: string): Promise<Response> {
  const provider = getProvider(providerId);
  if (!provider || !provider.enabled) {
    return errorJson(404, "PROVIDER_NOT_FOUND", `provider '${providerId}' is not configured`);
  }

  const token = callerToken(c.req.raw.headers);
  const target = targetForToken(token ?? undefined);
  if (!target) {
    // Deliberately vague: never echo the presented token.
    return errorJson(401, "BAD_TOKEN", "invalid proxy token");
  }

  // Everything after /api/ai/<id> is forwarded verbatim.
  const marker = `/api/ai/${providerId}`;
  const fullPath = new URL(c.req.url).pathname;
  const restPath = fullPath.startsWith(marker) ? fullPath.slice(marker.length) : "/";
  const search = new URL(c.req.url).search;

  let url: string;
  try {
    url = upstreamUrl(provider.baseUrl, restPath || "/", search);
  } catch {
    return errorJson(500, "BAD_BASE_URL", `provider '${providerId}' has an invalid baseUrl`);
  }

  const method = c.req.method.toUpperCase();
  const init: RequestInit = {
    method,
    headers: upstreamHeaders(provider, c.req.raw.headers),
    signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    redirect: "manual",
  };

  let requestModel: string | null = null;
  if (method !== "GET" && method !== "HEAD") {
    // Provider payloads are JSON; buffering them is what lets us rewrite
    // headers without a duplex request body.
    const shaped = withStreamUsage(
      await c.req.arrayBuffer(),
      provider.type,
      // Per-provider opt-out for gateways that reject unknown request fields.
      STREAM_USAGE && provider.streamUsage !== false,
    );
    init.body = shaped.body;
    requestModel = shaped.model;
  }

  const started = Date.now();
  let upstream: Response;
  try {
    upstream = await fetch(url, init);
  } catch (err) {
    const message = err instanceof Error ? err.message : "upstream request failed";
    console.error(`[ai-proxy] ${providerId} → ${url} failed: ${message}`);
    return errorJson(502, "UPSTREAM_FAILED", message);
  }

  const contentType = upstream.headers.get("content-type") ?? "";
  const mode = contentType.includes("text/event-stream")
    ? "stream"
    : contentType.includes("json")
      ? "json"
      : "none";

  // Only a completion request can carry usage; a GET (model list) must not
  // create an "unknown usage" line in the report every time it runs.
  const body =
    method === "POST" && upstream.body
      ? upstream.body.pipeThrough(
          teeUsage(createUsageExtractor(mode, provider.type as ProviderProtocol), (captured) => {
            recordUsage({
              target,
              provider,
              requestModel,
              mode,
              status: upstream.status,
              durationMs: Date.now() - started,
              captured,
            });
          }),
        )
      : upstream.body;

  return new Response(body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers: responseHeaders(upstream.headers),
  });
}

/** Pass-through that reads the body on its way to the client. */
function teeUsage(
  extractor: UsageExtractor,
  onDone: (captured: CapturedUsage) => void,
): TransformStream<Uint8Array, Uint8Array> {
  return new TransformStream({
    transform(chunk, controller) {
      // Accounting must never break the response.
      try {
        extractor.push(chunk);
      } catch {
        /* ignore */
      }
      controller.enqueue(chunk);
    },
    flush() {
      let captured: CapturedUsage = { usage: null, model: null };
      try {
        captured = extractor.finish();
      } catch {
        /* ignore */
      }
      try {
        onDone(captured);
      } catch {
        /* ignore */
      }
    },
  });
}

/** Write one usage line. Never throws: a failed log must not fail the call. */
function recordUsage(input: {
  target: string;
  provider: Provider;
  requestModel: string | null;
  mode: "stream" | "json" | "none";
  status: number;
  durationMs: number;
  captured: CapturedUsage;
}): void {
  try {
    const usage = input.captured.usage;
    const model = input.captured.model ?? input.requestModel ?? "unknown";
    const resolved = usage ? priceForModel(readCatalogue(), model, input.provider) : null;
    const now = new Date();
    appendUsage({
      ts: now.toISOString(),
      day: dayKey(now),
      target: input.target,
      provider: input.provider.id,
      model,
      mode: input.mode,
      status: input.status,
      durationMs: input.durationMs,
      input: usage?.input ?? 0,
      output: usage?.output ?? 0,
      cacheRead: usage?.cacheRead ?? 0,
      cacheWrite: usage?.cacheWrite ?? 0,
      reasoning: usage?.reasoning ?? 0,
      usd: usage && resolved ? estimateUsd(usage, resolved.price) : null,
      pricing: usage && resolved ? resolved.source : null,
      usageKnown: Boolean(usage),
    });
  } catch {
    /* accounting is best-effort */
  }
}

function errorJson(status: number, code: string, message: string): Response {
  // Both protocols tolerate a JSON error object; neither reads our body shape
  // on success, so this only ever surfaces in the harness log / UI test.
  return new Response(JSON.stringify({ error: { code, message } }), {
    status,
    headers: { "content-type": "application/json" },
  });
}
