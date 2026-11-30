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
 * Where a provider's model list lives. Used by the Settings "Test" button.
 * - base `https://api.anthropic.com`      → https://api.anthropic.com/v1/models
 * - base `https://openrouter.ai/api/v1`   → https://openrouter.ai/api/v1/models
 */
export function modelsUrl(baseUrl: string): string {
  const base = new URL(baseUrl);
  const prefix = base.pathname.replace(/\/+$/, "");
  return `${base.origin}${prefix || "/v1"}/models`;
}
