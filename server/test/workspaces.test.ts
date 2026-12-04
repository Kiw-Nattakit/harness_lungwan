/**
 * Managed workspace tests.
 *
 * The console may now create containers, so these rules are the containment:
 * a name is always prefixed, an image only ever comes from a server-side
 * template, and the registry is the only list of workspaces that can be
 * addressed later.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  addWorkspace,
  containerName,
  findTemplate,
  getWorkspace,
  listWorkspaces,
  MAX_WORKSPACES,
  removeWorkspace,
  templates,
  validateWorkspaceName,
  volumeName,
  WorkspaceError,
  type Workspace,
} from "../src/lib/workspaces.ts";

function ws(name: string): Workspace {
  return {
    name,
    container: containerName(name),
    template: "default",
    image: "ai-sandbox:latest",
    volume: volumeName(name),
    createdAt: new Date().toISOString(),
  };
}

test("names: slug only, prefixed in Docker, volume derived", () => {
  assert.equal(validateWorkspaceName(" Demo-1 "), "demo-1");
  assert.equal(containerName("demo"), "harness-ws-demo");
  assert.equal(volumeName("demo"), "harness-ws-demo-data");

  for (const bad of ["", "-x", "x-", "a/b", "a b", "a".repeat(31), "UPPER_OK_BUT_SLASH/", ".."]) {
    assert.throws(() => validateWorkspaceName(bad), WorkspaceError, `should reject '${bad}'`);
  }
});

test("templates: default comes from WORKSPACE_IMAGE", () => {
  const previous = { image: process.env.WORKSPACE_IMAGE, list: process.env.WORKSPACE_TEMPLATES };
  delete process.env.WORKSPACE_TEMPLATES;
  process.env.WORKSPACE_IMAGE = "my/agent:1";
  try {
    const list = templates();
    assert.equal(list.length, 1);
    assert.equal(list[0]?.id, "default");
    assert.equal(list[0]?.image, "my/agent:1");
    assert.equal(findTemplate("default").image, "my/agent:1");
    assert.throws(() => findTemplate("nope"), WorkspaceError);
  } finally {
    if (previous.image === undefined) delete process.env.WORKSPACE_IMAGE;
    else process.env.WORKSPACE_IMAGE = previous.image;
    if (previous.list === undefined) delete process.env.WORKSPACE_TEMPLATES;
    else process.env.WORKSPACE_TEMPLATES = previous.list;
  }
});

test("templates: JSON env is parsed, clamped, deduped and validated", () => {
  const previous = process.env.WORKSPACE_TEMPLATES;
  process.env.WORKSPACE_TEMPLATES = JSON.stringify([
    { id: "node", label: "Node dev", image: "agent-node:1", cpus: 99, memoryMb: 10, pidsLimit: 1 },
    { id: "node", label: "dup", image: "x" },
    { id: "BAD ID", image: "x" },
    { id: "py", image: "agent-py:1", cpus: 1.5, memoryMb: 2048 },
  ]);
  try {
    const list = templates();
    assert.deepEqual(
      list.map((t) => t.id),
      ["node", "py"],
    );
    const node = list[0]!;
    assert.equal(node.cpus, 16); // clamped
    assert.equal(node.memoryMb, 512); // clamped
    assert.equal(node.pidsLimit, 128); // clamped
    assert.equal(list[1]?.cpus, 1.5);
  } finally {
    if (previous === undefined) delete process.env.WORKSPACE_TEMPLATES;
    else process.env.WORKSPACE_TEMPLATES = previous;
  }
});

test("templates: broken JSON falls back to the default instead of failing", () => {
  const previous = process.env.WORKSPACE_TEMPLATES;
  process.env.WORKSPACE_TEMPLATES = "{not json";
  try {
    assert.equal(templates()[0]?.id, "default");
  } finally {
    if (previous === undefined) delete process.env.WORKSPACE_TEMPLATES;
    else process.env.WORKSPACE_TEMPLATES = previous;
  }
});

test("registry: add, get, list, remove, duplicates and the cap", () => {
  const dir = mkdtempSync(join(tmpdir(), "harness-ws-"));
  const previous = process.env.WORKSPACES_FILE;
  process.env.WORKSPACES_FILE = join(dir, "workspaces.json");
  try {
    assert.deepEqual(listWorkspaces(), []);
    addWorkspace(ws("demo"));
    assert.equal(getWorkspace("demo")?.container, "harness-ws-demo");
    assert.throws(() => addWorkspace(ws("demo")), WorkspaceError);

    for (let i = 1; i < MAX_WORKSPACES; i += 1) addWorkspace(ws(`w${i}`));
    assert.throws(
      () => addWorkspace(ws("overflow")),
      (err: unknown) => err instanceof WorkspaceError && err.code === "TOO_MANY_WORKSPACES",
    );

    removeWorkspace("demo");
    assert.equal(getWorkspace("demo"), undefined);
    assert.equal(listWorkspaces().length, MAX_WORKSPACES - 1);
  } finally {
    if (previous === undefined) delete process.env.WORKSPACES_FILE;
    else process.env.WORKSPACES_FILE = previous;
    rmSync(dir, { recursive: true, force: true });
  }
});
