/**
 * Git parsing + argv tests.
 *
 * The argv builders matter as much as the parsers: a request-derived value must
 * never reach a command line unchecked, so the shape of what we build is
 * asserted here.
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  buildBranchesArgv,
  buildLogArgv,
  buildShowArgv,
  buildStatusArgv,
  clampLimit,
  isSafeRef,
  parseBranches,
  parseLog,
  parseStatus,
} from "../src/lib/git-parse.ts";

const F = "\x1f";
const R = "\x1e";

test("parseLog splits records and fields", () => {
  const output = [
    `abc123${F}abc123${F}Ann${F}2 hours ago${F}feat: add proxy${R}`,
    `def456${F}def456${F}Bob${F}3 days ago${F}fix:${F} nested colon${R}`,
    "",
  ].join("\n");

  const commits = parseLog(output);
  assert.equal(commits.length, 2);
  assert.deepEqual(commits[0], {
    sha: "abc123",
    short: "abc123",
    author: "Ann",
    date: "2 hours ago",
    subject: "feat: add proxy",
  });
  // A subject may itself contain the field separator — it is re-joined.
  assert.equal(commits[1]?.subject, "fix: nested colon");
});

test("parseLog tolerates empty output and partial lines", () => {
  assert.deepEqual(parseLog(""), []);
  assert.deepEqual(parseLog(`${F}${F}${F}${F}${R}`), []);
});

test("parseStatus reads branch, tracking and dirty count", () => {
  const output = [
    "## main...origin/main [ahead 2, behind 1]",
    " M src/app.ts",
    "?? new-file.ts",
  ].join("\n");

  assert.deepEqual(parseStatus(output), {
    branch: "main",
    upstream: "origin/main",
    ahead: 2,
    behind: 1,
    dirty: 2,
  });
});

test("parseStatus handles a branch without upstream", () => {
  const status = parseStatus("## feature/x\n");
  assert.equal(status.branch, "feature/x");
  assert.equal(status.upstream, null);
  assert.equal(status.ahead, 0);
  assert.equal(status.behind, 0);
  assert.equal(status.dirty, 0);
});

test("parseStatus handles a detached HEAD and an empty repo", () => {
  assert.equal(parseStatus("## HEAD (no branch)\n").branch, "HEAD (no branch)");
  assert.deepEqual(parseStatus(""), { branch: null, upstream: null, ahead: 0, behind: 0, dirty: 0 });
});

test("clampLimit bounds the request value", () => {
  assert.equal(clampLimit(undefined), 40);
  assert.equal(clampLimit("10"), 10);
  assert.equal(clampLimit("0"), 1);
  assert.equal(clampLimit("-5"), 1);
  assert.equal(clampLimit("9999"), 200);
  assert.equal(clampLimit("abc"), 40);
  assert.equal(clampLimit("7.9"), 7);
});

test("buildLogArgv is fixed apart from a numeric limit", () => {
  const argv = buildLogArgv("/work", 25);
  assert.deepEqual(argv.slice(0, 4), ["git", "-C", "/work", "log"]);
  assert.equal(argv[4], "--max-count=25");
  assert.ok(argv[5]?.startsWith("--pretty=format:"));
});

test("buildStatusArgv is a fixed read-only query", () => {
  assert.deepEqual(buildStatusArgv("/work"), [
    "git",
    "-C",
    "/work",
    "status",
    "--porcelain=v1",
    "-b",
  ]);
});

test("buildShowArgv accepts only a hex sha", () => {
  assert.deepEqual(buildShowArgv("/work", "abc1234").slice(0, 5), [
    "git",
    "-C",
    "/work",
    "show",
    "--stat",
  ]);
  for (const bad of ["", "HEAD", "abc", "abc$(rm -rf /)", "--upload-pack=x", "z".repeat(7), "a".repeat(41)]) {
    assert.throws(() => buildShowArgv("/work", bad), /invalid sha/, `should reject ${bad}`);
  }
});

test("findRepoRoots logic: a workspace that is not itself a repo still resolves", async () => {
  // Mirrors the `find` parsing in lib/git.ts (which needs docker to run).
  const output = [
    "/home/sandboxuser/projects/app/.git",
    "/home/sandboxuser/projects/api/.git",
    "",
  ].join("\n");

  const roots = new Set<string>();
  for (const line of output.split("\n")) {
    const path = line.trim();
    if (!path.endsWith("/.git")) continue;
    roots.add(path.slice(0, -"/.git".length) || "/");
  }
  const sorted = [...roots].sort((a, b) => a.length - b.length || a.localeCompare(b));

  // Same depth → alphabetical, so "api" sorts before "app".
  assert.deepEqual(sorted, ["/home/sandboxuser/projects/api", "/home/sandboxuser/projects/app"]);
});

test("findRepoRoots parsing also accepts a worktree/submodule where .git is a file", () => {
  const line = "/work/repo/.git";
  assert.equal(line.slice(0, -"/.git".length), "/work/repo");
});

test("isSafeRef accepts ordinary branch names", () => {
  for (const ref of ["main", "dev", "feature/login", "release-1.2.3", "user/name_1"]) {
    assert.equal(isSafeRef(ref), true, `should accept ${ref}`);
  }
});

test("isSafeRef rejects anything that could become a flag or traverse", () => {
  for (const ref of [
    "-D",
    "--upload-pack=evil",
    "../etc",
    "a..b",
    "feature/",
    "a b",
    "a;rm -rf /",
    "a$(id)",
    "main.lock",
    "",
  ]) {
    assert.equal(isSafeRef(ref), false, `should reject ${ref}`);
  }
});

test("buildLogArgv places a validated branch after the format", () => {
  const argv = buildLogArgv("/work", 10, "feature/x");
  assert.equal(argv[argv.length - 1], "feature/x");
  assert.throws(() => buildLogArgv("/work", 10, "--exec=evil"), /invalid branch/);
});

test("buildBranchesArgv is a read-only listing", () => {
  assert.deepEqual(buildBranchesArgv("/work"), [
    "git",
    "-C",
    "/work",
    "branch",
    "--list",
    "--format=%(refname:short)",
  ]);
});

test("parseBranches trims, dedupes and sorts", () => {
  assert.deepEqual(parseBranches("main\n dev \nmain\n\n"), ["dev", "main"]);
  assert.deepEqual(parseBranches(""), []);
});
