/**
 * Workspace path guards.
 *
 * These are the only thing standing between a request and an arbitrary path
 * inside a container, so the escapes are asserted rather than assumed.
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import { joinPath, safeRelative, sanitizeFilename } from "../src/lib/paths.ts";
import { closeCodeFor } from "../src/lib/ws-close.ts";
import { HttpError } from "../src/lib/targets.ts";

test("safeRelative accepts ordinary relative paths", () => {
  assert.equal(safeRelative("src/app.ts"), "src/app.ts");
  assert.equal(safeRelative("./src/app.ts"), "src/app.ts");
  assert.equal(safeRelative("src//deep///file.ts"), "src/deep/file.ts");
  assert.equal(safeRelative(""), "");
  assert.equal(safeRelative("."), "");
  assert.equal(safeRelative("/"), "");
  assert.equal(safeRelative(undefined), "");
});

test("safeRelative rejects absolute paths", () => {
  assert.throws(() => safeRelative("/etc/passwd"), /relative/);
});

test("safeRelative rejects every traversal shape", () => {
  for (const attempt of [
    "..",
    "../",
    "../etc/passwd",
    "src/../../etc/passwd",
    "src/..",
    "a/b/../../../c",
  ]) {
    assert.throws(() => safeRelative(attempt), HttpError, `should reject ${attempt}`);
  }
});

test("safeRelative rejects NUL bytes", () => {
  assert.throws(() => safeRelative("src/a\0b"), HttpError);
});

test("joinPath never doubles or drops separators", () => {
  assert.equal(joinPath("/work", ""), "/work");
  assert.equal(joinPath("/work", "src/a.ts"), "/work/src/a.ts");
  assert.equal(joinPath("/", "src"), "/src");
  assert.equal(joinPath("/work/", "src"), "/work/src");
  assert.equal(joinPath("/", ""), "/");
});

test("sanitizeFilename strips directories and dangerous characters", () => {
  assert.equal(sanitizeFilename("../../etc/passwd"), "passwd");
  assert.equal(sanitizeFilename("C:\\Users\\me\\report.pdf"), "report.pdf");
  assert.equal(sanitizeFilename("a;rm -rf.txt"), "a_rm_-rf.txt");
  // A path separator wins first: only the last segment survives.
  assert.equal(sanitizeFilename("a;rm -rf /.txt"), "txt");
  assert.equal(sanitizeFilename("...hidden"), "hidden");
  assert.equal(sanitizeFilename(""), "file");
  assert.ok(sanitizeFilename("x".repeat(500)).length <= 120);
});

test("closeCodeFor maps errors to browser-visible codes", () => {
  assert.equal(closeCodeFor(new HttpError(403, "TARGET_NOT_ALLOWED", "x")), 4403);
  assert.equal(closeCodeFor(new HttpError(400, "BAD_TARGET", "x")), 4403);
  assert.equal(closeCodeFor(new HttpError(400, "BAD_PATH", "x")), 4400);
  assert.equal(closeCodeFor(new HttpError(404, "DIR_NOT_FOUND", "x")), 4404);
  assert.equal(closeCodeFor(new HttpError(409, "CONTAINER_NOT_RUNNING", "x")), 4500);
  assert.equal(closeCodeFor(new Error("boom")), 4500);
});

test("parseImages accepts pi's ImageContent shape", async () => {
  const { parseImages } = await import("../src/routes/chat.ts");
  const ok = parseImages([{ type: "image", data: "aGVsbG8=", mimeType: "image/png" }]);
  assert.equal(ok.error, null);
  assert.equal(ok.images.length, 1);
  assert.equal(ok.images[0]?.mimeType, "image/png");
});

test("parseImages rejects unknown types, oversize and malformed payloads", async () => {
  const { parseImages } = await import("../src/routes/chat.ts");
  assert.match(parseImages("nope").error ?? "", /array/);
  assert.match(parseImages([{ mimeType: "text/html", data: "aGk=" }]).error ?? "", /unsupported/);
  assert.match(parseImages([{ mimeType: "image/png", data: "" }]).error ?? "", /empty or too large/);
  assert.match(
    parseImages(Array.from({ length: 5 }, () => ({ mimeType: "image/png", data: "aGk=" }))).error ?? "",
    /too many/,
  );
  assert.equal(parseImages(undefined).error, null);
});
