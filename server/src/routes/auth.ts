/**
 * Optional authentication routes + guard (docs/AUTH.md).
 *
 * With `HARNESS_TOKEN` unset nothing changes: `GET /api/auth/me` reports
 * `required: false` and the SPA renders as before. With it set, every protected
 * request needs either the session cookie (browser) or
 * `Authorization: Bearer <token>` (curl/scripts).
 */

import type { Context, Hono, Next } from "hono";

import {
  COOKIE_NAME,
  MIN_TOKEN_LENGTH,
  authEnabled,
  authToken,
  buildSessionCookie,
  clearSessionCookie,
  cookieSecure,
  isPublicPath,
  issueSession,
  readCookie,
  tokenEquals,
  verifySession,
} from "../lib/auth.ts";

function bearer(c: Context): string {
  const header = c.req.header("authorization") ?? "";
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match?.[1]?.trim() ?? "";
}

/** Session cookie, or a Bearer token, or nothing. */
export function isAuthenticated(c: Context): boolean {
  if (!authEnabled()) return true;
  const cookie = readCookie(c.req.header("cookie"), COOKIE_NAME);
  if (verifySession(cookie)) return true;
  const token = bearer(c);
  return token ? tokenEquals(token, authToken()) : false;
}

export function registerAuthRoutes(app: Hono): void {
  /** Guard. Registered before every other route, so it covers REST and preview. */
  app.use("*", async (c: Context, next: Next) => {
    if (!authEnabled()) return next();
    const path = new URL(c.req.url).pathname;
    if (isPublicPath(path)) return next();
    if (isAuthenticated(c)) return next();

    // A browser navigating to the SPA shell is handled above; everything else
    // gets a JSON 401 the client can show.
    return c.json(
      {
        error: {
          code: "UNAUTHORIZED",
          message: "authentication required — open the console and log in",
        },
      },
      401,
    );
  });

  app.get("/api/auth/me", (c) => {
    const required = authEnabled();
    return c.json({
      required,
      authenticated: required ? isAuthenticated(c) : true,
      ttlMs: required ? Number(process.env.HARNESS_SESSION_TTL_MS ?? 0) || null : null,
    });
  });

  /** Body: { token } — sets the session cookie used by REST and the chat socket. */
  app.post("/api/auth/login", async (c) => {
    if (!authEnabled()) return c.json({ ok: true, required: false });

    let body: Record<string, unknown>;
    try {
      body = (await c.req.json()) as Record<string, unknown>;
    } catch {
      body = {};
    }
    const token = typeof body.token === "string" ? body.token.trim() : bearer(c);
    if (!token || !tokenEquals(token, authToken())) {
      // Small delay blunts online guessing; the token itself is long.
      await new Promise((resolve) => setTimeout(resolve, 250));
      return c.json({ error: { code: "BAD_TOKEN", message: "token is not correct" } }, 401);
    }

    const secure = cookieSecure(c.req.header("x-forwarded-proto"), c.req.url);
    c.header("set-cookie", buildSessionCookie(issueSession(), secure));
    return c.json({ ok: true, required: true });
  });

  app.post("/api/auth/logout", (c) => {
    const secure = cookieSecure(c.req.header("x-forwarded-proto"), c.req.url);
    c.header("set-cookie", clearSessionCookie(secure));
    return c.json({ ok: true });
  });
}

/** Fail fast at boot when a token is configured but too weak to matter. */
export function assertAuthConfig(): void {
  const token = authToken();
  if (token && token.length < MIN_TOKEN_LENGTH) {
    console.error(
      `[auth] HARNESS_TOKEN is shorter than ${MIN_TOKEN_LENGTH} characters — ` +
        "generate one with: openssl rand -base64 32",
    );
  }
}
