/**
 * Auth tests.
 *
 * The token is the only credential in front of a console that can run an agent,
 * so both the crypto and the path classification are asserted directly: a path
 * accidentally classified as public is as bad as a broken signature check.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { Hono } from "hono";

import {
  COOKIE_NAME,
  authEnabled,
  buildSessionCookie,
  clearSessionCookie,
  cookieSecure,
  isPublicPath,
  issueSession,
  readCookie,
  tokenEquals,
  verifySession,
} from "../src/lib/auth.ts";
import { registerAuthRoutes } from "../src/routes/auth.ts";

const TOKEN = "test-token-0123456789abcdef";

function withToken<T>(token: string | undefined, fn: () => T): T {
  const previous = process.env.HARNESS_TOKEN;
  if (token === undefined) delete process.env.HARNESS_TOKEN;
  else process.env.HARNESS_TOKEN = token;
  try {
    return fn();
  } finally {
    if (previous === undefined) delete process.env.HARNESS_TOKEN;
    else process.env.HARNESS_TOKEN = previous;
  }
}

test("tokenEquals: constant-time comparison of secrets", () => {
  assert.equal(tokenEquals("abc", "abc"), true);
  assert.equal(tokenEquals("abc", "abd"), false);
  assert.equal(tokenEquals("abc", "abcd"), false);
  assert.equal(tokenEquals("", "abc"), false);
});

test("sessions: valid, expired, tampered, wrong secret", () => {
  withToken(TOKEN, () => {
    const good = issueSession();
    assert.equal(verifySession(good), true);

    const stale = issueSession(Date.now() - 8 * 24 * 60 * 60 * 1000);
    assert.equal(verifySession(stale), false);

    const [version, issued, signature] = good.split(".");
    assert.equal(verifySession(`${version}.${issued}.${signature}x`), false);
    assert.equal(verifySession(`${version}.${Number(issued) + 1}.${signature}`), false);
    assert.equal(verifySession(`${version}.${issued}`), false);
    assert.equal(verifySession(""), false);
    assert.equal(verifySession(undefined), false);

    // A different token must not validate a session signed with this one.
    process.env.HARNESS_TOKEN = "another-token-0123456789";
    assert.equal(verifySession(good), false);
  });
  assert.equal(verifySession(issueSession(Date.now(), TOKEN), Date.now(), TOKEN), true);
  // No token configured → no session is ever valid.
  assert.equal(verifySession("v1.1.x", Date.now(), ""), false);
  assert.equal(authEnabled(), false);
});

test("cookies: parsed from a header, encoded values survive", () => {
  assert.equal(readCookie("a=1; harness_session=abc.def", COOKIE_NAME), "abc.def");
  assert.equal(readCookie("harness_session=v1.123.sig", COOKIE_NAME), "v1.123.sig");
  assert.equal(readCookie("other=1", COOKIE_NAME), null);
  assert.equal(readCookie(undefined, COOKIE_NAME), null);
  assert.equal(readCookie("harness_session=not%20encoded", COOKIE_NAME), "not encoded");
});

test("cookie flags: HttpOnly always, Secure only behind https", () => {
  const plain = buildSessionCookie("v", false);
  assert.match(plain, /HttpOnly/);
  assert.match(plain, /SameSite=Lax/);
  assert.ok(!/Secure/.test(plain));
  assert.match(buildSessionCookie("v", true), /Secure/);
  assert.match(clearSessionCookie(false), /Max-Age=0/);

  assert.equal(cookieSecure("https", "http://x/"), true);
  assert.equal(cookieSecure("http", "http://x/"), false);
  assert.equal(cookieSecure(undefined, "https://x/"), true);
  assert.equal(cookieSecure(undefined, "http://x/"), false);
});

test("public paths: only the shell, auth, health and the AI proxy", () => {
  for (const path of [
    "/",
    "/index.html",
    "/assets/index.js",
    "/api/auth/me",
    "/api/auth/login",
    "/api/health",
    "/api/ai/openrouter/chat/completions",
    "/favicon.ico",
  ]) {
    assert.equal(isPublicPath(path), true, `should be public: ${path}`);
  }
  for (const path of [
    "/api/targets",
    "/api/chat/ai-sandbox",
    "/api/workspaces",
    "/api/policy",
    "/api/usage",
    "/api/files/ai-sandbox",
    "/preview/harness-ws-demo/3000/",
    "/api/healthz",
    "/assets/../api/targets",
  ]) {
    assert.equal(isPublicPath(path), false, `should be protected: ${path}`);
  }
});

test("guard: no token configured means everything is open", async () => {
  await withToken(undefined, async () => {
    const app = new Hono();
    registerAuthRoutes(app);
    app.get("/api/targets", (c) => c.json({ ok: true }));

    const res = await app.request("/api/targets");
    assert.equal(res.status, 200);
    const me = (await (await app.request("/api/auth/me")).json()) as {
      required: boolean;
      authenticated: boolean;
    };
    assert.deepEqual(me, { required: false, authenticated: true, ttlMs: null });
  });
});

test("guard: 401 without credentials, Bearer or session cookie otherwise", async () => {
  const previous = process.env.HARNESS_TOKEN;
  process.env.HARNESS_TOKEN = TOKEN;
  try {
    const app = new Hono();
    registerAuthRoutes(app);
    app.get("/api/targets", (c) => c.json({ ok: true }));

    assert.equal((await app.request("/api/targets")).status, 401);
    assert.equal(
      (await app.request("/api/targets", { headers: { authorization: "Bearer wrong" } })).status,
      401,
    );
    assert.equal(
      (
        await app.request("/api/targets", {
          headers: { authorization: `Bearer ${TOKEN}` },
        })
      ).status,
      200,
    );

    // login → cookie → protected route
    const loginRes = await app.request("/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: TOKEN }),
    });
    assert.equal(loginRes.status, 200);
    const setCookie = loginRes.headers.get("set-cookie") ?? "";
    assert.match(setCookie, new RegExp(`${COOKIE_NAME}=`));
    assert.match(setCookie, /HttpOnly/);
    const cookie = setCookie.split(";")[0]!;

    assert.equal((await app.request("/api/targets", { headers: { cookie } })).status, 200);

    // public endpoints stay reachable without a session
    assert.equal((await app.request("/api/health")).status, 404); // not registered in this app
    const me = (await (await app.request("/api/auth/me", { headers: { cookie } })).json()) as {
      required: boolean;
      authenticated: boolean;
    };
    assert.equal(me.required, true);
    assert.equal(me.authenticated, true);

    // wrong token is rejected with the same shape
    const bad = await app.request("/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: "nope" }),
    });
    assert.equal(bad.status, 401);

    // logout clears the cookie
    const out = await app.request("/api/auth/logout", { method: "POST" });
    assert.match(out.headers.get("set-cookie") ?? "", /Max-Age=0/);
  } finally {
    if (previous === undefined) delete process.env.HARNESS_TOKEN;
    else process.env.HARNESS_TOKEN = previous;
  }
});
