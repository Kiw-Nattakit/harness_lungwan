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
 */

import type { Context } from "hono";

import {
  callerToken,
  responseHeaders,
  upstreamHeaders,
  upstreamUrl,
} from "../lib/ai-forward.ts";
import { getProvider, targetForToken } from "../lib/providers.ts";

const UPSTREAM_TIMEOUT_MS = 15 * 60 * 1000;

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

  if (method !== "GET" && method !== "HEAD") {
    // Provider payloads are JSON; buffering them is what lets us rewrite
    // headers without a duplex request body.
    init.body = await c.req.arrayBuffer();
  }

  let upstream: Response;
  try {
    upstream = await fetch(url, init);
  } catch (err) {
    const message = err instanceof Error ? err.message : "upstream request failed";
    console.error(`[ai-proxy] ${providerId} → ${url} failed: ${message}`);
    return errorJson(502, "UPSTREAM_FAILED", message);
  }

  return new Response(upstream.body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers: responseHeaders(upstream.headers),
  });
}

function errorJson(status: number, code: string, message: string): Response {
  // Both protocols tolerate a JSON error object; neither reads our body shape
  // on success, so this only ever surfaces in the harness log / UI test.
  return new Response(JSON.stringify({ error: { code, message } }), {
    status,
    headers: { "content-type": "application/json" },
  });
}
