/**
 * Preview routing tests — pure parsing and rewriting.
 *
 * These decide whether a Host header can reach a container and whether an app's
 * own paths survive the path-mode rewrite, so both are asserted directly.
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  forwardRequestHeaders,
  forwardResponseHeaders,
  injectPreviewBase,
  parsePreviewHost,
  parsePreviewPath,
  PREVIEW_PREFIX,
  rewriteLocation,
} from "../src/lib/preview.ts";

test("host mode: <container>-<port>.<domain>[:port]", () => {
  assert.deepEqual(parsePreviewHost("harness-ws-demo-3000.localhost:2001"), {
    target: "harness-ws-demo",
    port: 3000,
  });
  assert.deepEqual(parsePreviewHost("DEMO-8080.localhost"), { target: "demo", port: 8080 });
  // a real domain works the same way
  assert.deepEqual(parsePreviewHost("ai-sandbox-5173.preview.example.com", "preview.example.com"), {
    target: "ai-sandbox",
    port: 5173,
  });
});

test("host mode: rejects other hosts and bad ports", () => {
  assert.equal(parsePreviewHost("localhost:2001"), null);
  assert.equal(parsePreviewHost("evil.example.com:2001"), null);
  assert.equal(parsePreviewHost(undefined), null);
  assert.equal(parsePreviewHost("demo.localhost"), null);
  assert.equal(parsePreviewHost("demo-0.localhost"), null);
  assert.equal(parsePreviewHost("demo-70000.localhost"), null);
  assert.equal(parsePreviewHost("demo-abc.localhost"), null);
});

test("path mode: /preview/<target>/<port>/rest", () => {
  assert.deepEqual(parsePreviewPath("/preview/harness-ws-demo/3000/assets/app.js"), {
    target: "harness-ws-demo",
    port: 3000,
    rest: "/assets/app.js",
    search: "",
  });
  assert.deepEqual(parsePreviewPath("/preview/demo/8080"), {
    target: "demo",
    port: 8080,
    rest: "/",
    search: "",
  });
  assert.equal(parsePreviewPath("/preview/demo/0"), null);
  assert.equal(parsePreviewPath("/preview/demo"), null);
  assert.equal(parsePreviewPath("/api/health"), null);
  assert.equal(PREVIEW_PREFIX, "/preview/");
});

test("redirects stay inside the preview prefix", () => {
  assert.equal(rewriteLocation("/login", "demo", 3000), "/preview/demo/3000/login");
  assert.equal(rewriteLocation("/preview/demo/3000/login", "demo", 3000), "/preview/demo/3000/login");
  assert.equal(rewriteLocation("https://idp.example.com/x", "demo", 3000), "https://idp.example.com/x");
  assert.equal(rewriteLocation("//cdn.example.com/x", "demo", 3000), "//cdn.example.com/x");
});

test("html rewrite: base tag + absolute attributes, no double prefix", () => {
  const html = [
    '<html><head><link rel="stylesheet" href="/style.css"></head>',
    '<body><script src="/app.js"></script>',
    '<img src="logo.png"><a href="//cdn.example.com/x">cdn</a>',
    '<a href="/preview/demo/3000/keep">already</a></body></html>',
  ].join("");

  const out = injectPreviewBase(html, "demo", 3000);
  assert.ok(out.includes('<base href="/preview/demo/3000/">'), "base tag injected");
  assert.equal(out.match(/<base /g)?.length, 1);
  assert.ok(out.includes('href="/preview/demo/3000/style.css"'));
  assert.ok(out.includes('src="/preview/demo/3000/app.js"'));
  assert.ok(out.includes('src="logo.png"'), "relative paths are left to <base>");
  assert.ok(out.includes('href="//cdn.example.com/x"'), "protocol-relative untouched");
  assert.ok(out.includes('href="/preview/demo/3000/keep"'), "already prefixed not doubled");
  assert.ok(!out.includes("/preview/demo/3000/preview/demo/3000/"), "no double prefix anywhere");
});

test("html rewrite: a document without <head> still gets the base tag", () => {
  const out = injectPreviewBase("<div>hi</div>", "demo", 3000);
  assert.ok(out.startsWith('<base href="/preview/demo/3000/">'));
});

test("header filtering: hop-by-hop and decoding lies are dropped", () => {
  const req = new Headers({
    host: "console:2001",
    accept: "text/html",
    "content-length": "12",
    connection: "keep-alive",
    "accept-encoding": "gzip",
  });
  const forwarded = forwardRequestHeaders(req, "demo-3000.localhost:2001");
  assert.equal(forwarded.get("host"), "demo-3000.localhost:2001");
  assert.equal(forwarded.get("accept"), "text/html");
  assert.equal(forwarded.get("content-length"), null);
  assert.equal(forwarded.get("connection"), null);
  assert.equal(forwarded.get("accept-encoding"), null);

  const res = forwardResponseHeaders(
    new Headers({ "content-type": "text/html", "content-encoding": "gzip", "content-length": "99" }),
  );
  assert.equal(res.get("content-type"), "text/html");
  assert.equal(res.get("content-encoding"), null);
  assert.equal(res.get("content-length"), null);
});
