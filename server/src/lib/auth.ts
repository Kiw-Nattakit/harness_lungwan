/**
 * Optional console authentication (`HARNESS_TOKEN`).
 *
 * Default behaviour is unchanged: no token configured → everything is open, the
 * SSH tunnel is the boundary. Setting `HARNESS_TOKEN` puts a session cookie in
 * front of every protected surface so the console can sit behind a public
 * reverse proxy.
 *
 * Why a cookie and not a Bearer header: a browser cannot attach headers to a
 * WebSocket handshake. A stateless HMAC cookie works for REST *and* the chat
 * socket, survives a harness restart, and needs no session store.
 *
 * Pure module: signing/verification and path classification are unit-testable.
 */

import { createHmac, timingSafeEqual } from "node:crypto";

export const COOKIE_NAME = "harness_session";
const VERSION = "v1";

export function authToken(): string {
  return process.env.HARNESS_TOKEN?.trim() ?? "";
}

export function authEnabled(): boolean {
  return authToken().length > 0;
}

/** Minimum length so an accidental short token is rejected loudly at boot. */
export const MIN_TOKEN_LENGTH = 16;

export function sessionTtlMs(): number {
  const raw = Number(process.env.HARNESS_SESSION_TTL_MS ?? String(7 * 24 * 60 * 60 * 1000));
  return Number.isFinite(raw) && raw >= 60_000 ? Math.trunc(raw) : 7 * 24 * 60 * 60 * 1000;
}

/** Compare two secrets without leaking their length or content via timing. */
export function tokenEquals(given: string, expected: string): boolean {
  const key = createHmac("sha256", "harness-auth-compare").update(expected).digest();
  const a = createHmac("sha256", key).update(given).digest();
  const b = createHmac("sha256", key).update(expected).digest();
  return timingSafeEqual(a, b);
}

function sign(payload: string, token: string): string {
  return createHmac("sha256", `harness-session:${token}`).update(payload).digest("base64url");
}

/** `v1.<issuedAt>.<signature>` — stateless, so a restart keeps sessions. */
export function issueSession(now = Date.now(), token = authToken()): string {
  const payload = `${VERSION}.${now}`;
  return `${payload}.${sign(payload, token)}`;
}

export function verifySession(
  value: string | undefined | null,
  now = Date.now(),
  token = authToken(),
): boolean {
  if (!value || !token) return false;
  const parts = value.split(".");
  if (parts.length !== 3 || parts[0] !== VERSION) return false;
  const issuedAt = Number(parts[1]);
  if (!Number.isFinite(issuedAt)) return false;
  const age = now - issuedAt;
  if (age < 0 || age > sessionTtlMs()) return false;

  const expected = sign(`${parts[0]}.${parts[1]}`, token);
  const given = parts[2] ?? "";
  if (given.length !== expected.length) return false;
  return timingSafeEqual(Buffer.from(given), Buffer.from(expected));
}

/** Minimal cookie parser: enough for one session cookie, no dependencies. */
export function readCookie(header: string | undefined, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index < 0) continue;
    if (part.slice(0, index).trim() !== name) continue;
    const raw = part.slice(index + 1).trim();
    try {
      return decodeURIComponent(raw);
    } catch {
      return raw;
    }
  }
  return null;
}

/**
 * Paths that must work without a session:
 *
 *   /api/health      monitoring and tunnel checks (reachability only)
 *   /api/auth/*      login/logout/me — how you get a session
 *   /api/ai/*        called by pi inside containers with the placeholder token,
 *                    which is its own credential (docs/AI-PROXY.md)
 *   the SPA shell    the login form lives in it; it holds no data
 */
export function isPublicPath(pathname: string): boolean {
  // Normalise dot segments first: `/assets/../api/targets` must be judged as
  // `/api/targets`, not as an asset. (The caller already uses URL.pathname, but
  // this must not depend on that.)
  let path: string;
  try {
    path = new URL(pathname, "http://local").pathname;
  } catch {
    return false;
  }
  if (path === "/" || path === "/index.html") return true;
  if (path.startsWith("/assets/")) return true;
  if (path.startsWith("/api/auth/")) return true;
  if (path === "/api/health") return true;
  if (path.startsWith("/api/ai/")) return true;
  if (/^\/(favicon[^/]*|robots\.txt|manifest\.webmanifest)$/.test(path)) return true;
  return false;
}

/**
 * `Secure` is set when the request actually arrived over https (behind the
 * operator's TLS proxy), so a plain-http tunnel still receives the cookie.
 */
export function cookieSecure(forwardedProto: string | undefined, url: string): boolean {
  if (forwardedProto?.split(",")[0]?.trim().toLowerCase() === "https") return true;
  return url.startsWith("https://");
}

export function buildSessionCookie(value: string, secure: boolean): string {
  const parts = [
    `${COOKIE_NAME}=${encodeURIComponent(value)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${Math.floor(sessionTtlMs() / 1000)}`,
  ];
  if (secure) parts.push("Secure");
  return parts.join("; ");
}

export function clearSessionCookie(secure: boolean): string {
  const parts = [`${COOKIE_NAME}=`, "Path=/", "HttpOnly", "SameSite=Lax", "Max-Age=0"];
  if (secure) parts.push("Secure");
  return parts.join("; ");
}
