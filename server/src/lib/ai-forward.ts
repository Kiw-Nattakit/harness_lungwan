/**
 * Pure helpers for the AI proxy. Kept separate from the route so the URL and
 * header rewriting can be unit-tested without a network.
 */

import type { Provider } from "./providers.ts";

/** Headers that must not be forwarded, or that carry credentials. */
const DROP_REQUEST = new Set([
  "host",
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "content-length",
  "authorization",
  "x-api-key",
  "cookie",
  "accept-encoding",
]);

/** fetch() returns a decoded body, so the length/encoding of the upstream
 * response would be a lie. Streaming headers are also re-computed. */
const DROP_RESPONSE = new Set([
  "content-encoding",
  "content-length",
  "transfer-encoding",
  "connection",
  "keep-alive",
  "set-cookie",
]);

/**
 * `baseUrl` is origin + optional path prefix (`https://openrouter.ai/api/v1`).
 * pi appends its own suffix (`/chat/completions`, `/v1/messages`), which arrives
 * here as `restPath`.
 */
export function upstreamUrl(baseUrl: string, restPath: string, search = ""): string {
  const base = new URL(baseUrl);
  const prefix = base.pathname.replace(/\/+$/, "");
  const suffix = restPath.startsWith("/") ? restPath : `/${restPath}`;
  return `${base.origin}${prefix}${suffix}${search}`;
}

/** Replace the placeholder token with the real credential, per API style. */
export function upstreamHeaders(provider: Provider, incoming: Headers): Headers {
  const out = new Headers();
  for (const [key, value] of incoming) {
    if (DROP_REQUEST.has(key.toLowerCase())) continue;
    out.set(key, value);
  }

  if (provider.type === "anthropic-messages") {
    out.set("x-api-key", provider.apiKey);
    if (!out.has("anthropic-version")) out.set("anthropic-version", "2023-06-01");
  } else {
    out.set("authorization", `Bearer ${provider.apiKey}`);
  }
  return out;
}

export function responseHeaders(incoming: Headers): Headers {
  const out = new Headers();
  for (const [key, value] of incoming) {
    if (DROP_RESPONSE.has(key.toLowerCase())) continue;
    out.set(key, value);
  }
  return out;
}

/** Pull the caller's token out of either auth style. */
export function callerToken(headers: Headers): string | null {
  const auth = headers.get("authorization");
  if (auth) {
    const match = /^Bearer\s+(.+)$/i.exec(auth.trim());
    if (match?.[1]) return match[1].trim();
  }
  const key = headers.get("x-api-key");
  if (key?.trim()) return key.trim();
  return null;
}

/**
 * Read the request's JSON body, learn the model, and — for an
 * OpenAI-compatible streaming request — add `stream_options.include_usage`.
 *
 * Providers send no `usage` on a stream unless this flag is present, so without
 * it the usage report would be blind. A body that is not JSON, or a request that
 * is not streaming, is forwarded byte-for-byte.
 */
export function withStreamUsage(
  raw: ArrayBuffer,
  protocol: "openai-completions" | "anthropic-messages",
  enabled = true,
): { body: Uint8Array; model: string | null } {
  const original = new Uint8Array(raw);
  if (raw.byteLength === 0) return { body: original, model: null };

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(new TextDecoder().decode(raw)) as Record<string, unknown>;
  } catch {
    return { body: original, model: null }; // not JSON — forward untouched
  }

  const model = typeof parsed.model === "string" ? parsed.model : null;
  if (protocol !== "openai-completions" || parsed.stream !== true || !enabled) {
    return { body: original, model };
  }

  const existing =
    parsed.stream_options && typeof parsed.stream_options === "object"
      ? (parsed.stream_options as Record<string, unknown>)
      : {};
  if (existing.include_usage === true) return { body: original, model };

  parsed.stream_options = { ...existing, include_usage: true };
  return { body: new TextEncoder().encode(JSON.stringify(parsed)), model };
}

/**
 * Where a provider's model list lives. Used by the Settings "Test" button.
 * - base `https://api.anthropic.com`      → https://api.anthropic.com/v1/models
 * - base `https://openrouter.ai/api/v1`   → https://openrouter.ai/api/v1/models
 */
export function modelsUrl(baseUrl: string): string {
  const base = new URL(baseUrl);
  const prefix = base.pathname.replace(/\/+$/, "");
  return `${base.origin}${prefix || "/v1"}/models`;
}
