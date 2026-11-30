import { test } from "node:test";
import assert from "node:assert/strict";

import { parseAllowlist, resolveTarget, HttpError } from "../src/lib/targets.ts";

test("parseAllowlist: trims, drops empties, dedupes, keeps order", () => {
  assert.deepEqual(parseAllowlist(" a , b ,, c "), ["a", "b", "c"]);
  assert.deepEqual(parseAllowlist("ai-sandbox,ai-sandbox"), ["ai-sandbox"]);
  assert.deepEqual(parseAllowlist(""), []);
  assert.deepEqual(parseAllowlist(undefined), []);
  assert.deepEqual(parseAllowlist(null), []);
  // order is preserved (first occurrence wins)
  assert.deepEqual(parseAllowlist("b,a,b"), ["b", "a"]);
});

test("resolveTarget: allowlisted name is returned", () => {
  const allowed = parseAllowlist("ai-sandbox,other");
  assert.equal(resolveTarget("ai-sandbox", allowed), "ai-sandbox");
  assert.equal(resolveTarget("  ai-sandbox  ", allowed), "ai-sandbox");
});

test("resolveTarget: non-allowlisted name throws 403", () => {
  const allowed = parseAllowlist("ai-sandbox");
  assert.throws(
    () => resolveTarget("evil", allowed),
    (err: unknown) => {
      assert.ok(err instanceof HttpError);
      assert.equal(err.status, 403);
      assert.equal(err.code, "TARGET_NOT_ALLOWED");
      return true;
    },
  );
});

test("resolveTarget: matching is case-sensitive", () => {
  const allowed = parseAllowlist("ai-sandbox");
  // Docker container names are case-sensitive; accepting either case would let
  // a differently-named container through.
  assert.throws(() => resolveTarget("AI-Sandbox", allowed), HttpError);
});

test("resolveTarget: empty / undefined throws 400", () => {
  const allowed = parseAllowlist("ai-sandbox");
  for (const bad of ["", "   ", undefined]) {
    assert.throws(
      () => resolveTarget(bad as string | undefined, allowed),
      (err: unknown) => err instanceof HttpError && err.status === 400,
    );
  }
});

test("resolveTarget: empty allowlist rejects everything", () => {
  assert.throws(() => resolveTarget("ai-sandbox", []), HttpError);
});

test("resolveTarget: injection-shaped names never pass the allowlist", () => {
  const allowed = parseAllowlist("ai-sandbox");
  const attacks = [
    "ai-sandbox; rm -rf /",
    "ai-sandbox && id",
    "$(id)",
    "ai-sandbox`id`",
    "../ai-sandbox",
    "ai-sandbox\n",
  ];
  // Only exact matches to the allowlist survive; whitespace is trimmed so
  // "ai-sandbox\n" resolves to the legitimate name, which is fine.
  for (const a of attacks) {
    if (a.trim() === "ai-sandbox") continue;
    assert.throws(() => resolveTarget(a, allowed), HttpError, `should reject ${JSON.stringify(a)}`);
  }
});
