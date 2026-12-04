/**
 * Tests for the read-before-acting extension that ships to target containers.
 *
 * Plain JavaScript asset (it runs inside pi), imported directly. These
 * assertions are the guard's contract: a false negative would let the agent
 * change files without having read the operator's required documents.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import {
  loadManifest,
  normalizePath,
  pathsToMarkRead,
  pendingReads,
  requirementMessage,
  shouldBlock,
} from "../assets/harness-knowledge-guard.js";

const REQUIRED = [
  { id: "a", title: "Rule A", path: "/agent/skills/kb-a/SKILL.md" },
  { id: "b", title: "Rule B", path: "/agent/skills/kb-b/SKILL.md" },
];

test("normalizePath: absolute, relative, @-prefixed and .. segments", () => {
  assert.equal(normalizePath("/a/b/c.md"), "/a/b/c.md");
  assert.equal(normalizePath("a/b.md", "/work"), "/work/a/b.md");
  assert.equal(normalizePath("./a/../b.md", "/work"), "/work/b.md");
  assert.equal(normalizePath("@/work/c.md", "/work"), "/work/c.md");
  assert.equal(normalizePath("", "/work"), "");
  assert.equal(normalizePath(undefined, "/work"), "");
});

test("pendingReads: only unread entries, tolerant of junk input", () => {
  assert.deepEqual(pendingReads(REQUIRED, new Set()), REQUIRED);
  assert.deepEqual(pendingReads(REQUIRED, new Set(["/agent/skills/kb-a/SKILL.md"])), [REQUIRED[1]]);
  assert.deepEqual(pendingReads(REQUIRED, new Set(REQUIRED.map((r) => r.path))), []);
  assert.deepEqual(pendingReads(undefined, new Set()), []);
});

test("shouldBlock: only when something is pending and the tool mutates", () => {
  const tools = ["bash", "write", "edit"];
  assert.equal(shouldBlock("write", tools, REQUIRED), true);
  assert.equal(shouldBlock("read", tools, REQUIRED), false);
  assert.equal(shouldBlock("write", tools, []), false);
  assert.equal(shouldBlock(undefined, tools, REQUIRED), false);
});

test("pathsToMarkRead: a read of the file satisfies it", () => {
  const marked = pathsToMarkRead(
    { toolName: "read", input: { path: "/agent/skills/kb-a/SKILL.md" } },
    REQUIRED,
  );
  assert.deepEqual(marked, ["/agent/skills/kb-a/SKILL.md"]);
});

test("pathsToMarkRead: a relative read resolves against the workspace", () => {
  const marked = pathsToMarkRead(
    { toolName: "read", input: { path: "../agent/skills/kb-a/SKILL.md" } },
    REQUIRED,
    "/home/sandboxuser/workspace",
  );
  assert.deepEqual(marked, ["/home/sandboxuser/agent/skills/kb-a/SKILL.md"]);
});

test("pathsToMarkRead: cat through bash counts too", () => {
  const marked = pathsToMarkRead(
    { toolName: "bash", input: { command: "cat /agent/skills/kb-b/SKILL.md" } },
    REQUIRED,
  );
  assert.deepEqual(marked, ["/agent/skills/kb-b/SKILL.md"]);
});

test("requirementMessage: lists every pending document with its path", () => {
  const message = requirementMessage(REQUIRED);
  assert.match(message, /KNOWLEDGE REQUIRED/);
  assert.match(message, /Rule A: \/agent\/skills\/kb-a\/SKILL\.md/);
  assert.match(message, /Rule B: \/agent\/skills\/kb-b\/SKILL\.md/);
});

test("loadManifest: missing file means no requirement", () => {
  const url = pathToFileURL(join(tmpdir(), "harness-guard-does-not-exist.json"));
  assert.deepEqual(loadManifest(url), { files: [], blockTools: [] });
});

test("loadManifest: drops entries whose file is gone, keeps blockTools", () => {
  const dir = mkdtempSync(join(tmpdir(), "harness-guard-"));
  const present = join(dir, "SKILL.md");
  writeFileSync(present, "x");
  const manifest = join(dir, "manifest.json");
  writeFileSync(
    manifest,
    JSON.stringify({
      version: 1,
      blockTools: ["bash", "write"],
      files: [
        { id: "a", title: "A", path: present },
        { id: "gone", title: "Gone", path: join(dir, "missing.md") },
        { id: "relative", title: "Rel", path: "skills/kb-x/SKILL.md" },
        "junk",
      ],
    }),
  );
  try {
    const loaded = loadManifest(pathToFileURL(manifest));
    assert.deepEqual(
      loaded.files.map((f: { id: string }) => f.id),
      ["a"],
    );
    assert.deepEqual(loaded.blockTools, ["bash", "write"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("loadManifest: corrupt JSON is not fatal", () => {
  const dir = mkdtempSync(join(tmpdir(), "harness-guard-"));
  const manifest = join(dir, "manifest.json");
  writeFileSync(manifest, "{not json");
  try {
    assert.deepEqual(loadManifest(pathToFileURL(manifest)), { files: [], blockTools: [] });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/**
 * End-to-end wiring: a fake pi instance, a real manifest, real handlers.
 * This is the behaviour the operator relies on, not just the helpers.
 */
test("guard blocks mutating tools until the required file is read", async () => {
  const { default: knowledgeGuard } = await import("../assets/harness-knowledge-guard.js");

  const dir = mkdtempSync(join(tmpdir(), "harness-guard-e2e-"));
  const skill = join(dir, "SKILL.md");
  writeFileSync(skill, "# Rule A\n");
  const manifest = join(dir, "guard.json");
  writeFileSync(
    manifest,
    JSON.stringify({
      version: 1,
      blockTools: ["bash", "write", "edit"],
      files: [{ id: "a", title: "Rule A", path: skill }],
    }),
  );
  const previous = process.env.HARNESS_KNOWLEDGE_GUARD_FILE;
  process.env.HARNESS_KNOWLEDGE_GUARD_FILE = manifest;

  try {
    const handlers: Record<string, (event?: unknown) => Promise<unknown>> = {};
    const pi = { on: (name: string, fn: (event?: unknown) => Promise<unknown>) => {
      handlers[name] = fn;
    } };
    knowledgeGuard(pi);

    await handlers.session_start?.({});
    const blocked = (await handlers.tool_call?.({ toolName: "write", input: { path: "a.ts" } })) as
      | { block?: boolean; reason?: string }
      | undefined;
    assert.equal(blocked?.block, true);
    assert.match(blocked?.reason ?? "", /Rule A/);

    // A read of the file (any path spelling that resolves to it) satisfies it.
    await handlers.tool_result?.({
      toolName: "read",
      input: { path: skill },
      isError: false,
    });
    assert.equal(await handlers.tool_call?.({ toolName: "write", input: {} }), undefined);

    // Compaction re-arms the requirement.
    await handlers.session_before_compact?.({});
    const again = (await handlers.tool_call?.({ toolName: "bash", input: { command: "ls" } })) as
      | { block?: boolean }
      | undefined;
    assert.equal(again?.block, true);
  } finally {
    if (previous === undefined) delete process.env.HARNESS_KNOWLEDGE_GUARD_FILE;
    else process.env.HARNESS_KNOWLEDGE_GUARD_FILE = previous;
    rmSync(dir, { recursive: true, force: true });
  }
});
