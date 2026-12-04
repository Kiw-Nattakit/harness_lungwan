/**
 * Live-policy extension tests.
 *
 * The promise to the operator is "edit a rule, the running agent follows it on
 * its next message". That depends on the extension re-reading the file and on
 * the injection point being a prompt section (so pi's prompt diff does not churn
 * the cache).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  readPolicyFile,
  SECTION,
  wrapPolicy,
  default as policyExtension,
} from "../assets/harness-policy.js";

type Handler = (event?: unknown) => Promise<unknown>;

async function withTempPolicy<T>(fn: (path: string) => T | Promise<T>): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), "harness-policy-ext-"));
  const previous = process.env.HARNESS_POLICY_FILE;
  const path = join(dir, "harness-policy.md");
  process.env.HARNESS_POLICY_FILE = path;
  try {
    return await fn(path);
  } finally {
    if (previous === undefined) delete process.env.HARNESS_POLICY_FILE;
    else process.env.HARNESS_POLICY_FILE = previous;
    rmSync(dir, { recursive: true, force: true });
  }
}

test("readPolicyFile: missing file means no policy", async () => {
  await withTempPolicy(() => {
    assert.equal(readPolicyFile(), "");
  });
});

test("readPolicyFile: picks up an edited file (mtime cache is invalidated)", async () => {
  await withTempPolicy((path) => {
    writeFileSync(path, "# v1\nDo A.");
    assert.equal(readPolicyFile(), "# v1\nDo A.");

    writeFileSync(path, "# v2\nDo B.");
    // Force a distinct mtime: two writes can land in the same millisecond.
    const future = new Date(Date.now() + 2000);
    utimesSync(path, future, future);
    assert.equal(readPolicyFile(), "# v2\nDo B.");
  });
});

test("wrapPolicy: stable tag name", () => {
  assert.equal(wrapPolicy("x"), `<${SECTION}>\nx\n</${SECTION}>`);
});

test("extension injects the policy as a prompt section on every run", async () => {
  await withTempPolicy(async (path) => {
    writeFileSync(path, "Never delete files without asking.");
    const handlers: Record<string, Handler> = {};
    const pi = {
      on(name: string, fn: Handler) {
        handlers[name] = fn;
      },
    };
    policyExtension(pi);

    const options: { sections?: Record<string, string> } = {};
    await handlers.before_agent_start?.({ systemPromptOptions: options });
    assert.equal(options.sections?.[SECTION], "Never delete files without asking.");

    // No options (older pi) → appended prompt instead of nothing.
    const returned = (await handlers.before_agent_start?.({ systemPrompt: "BASE" })) as
      | { systemPrompt?: string }
      | undefined;
    assert.match(returned?.systemPrompt ?? "", /^BASE\n\n<operator_policy>/);

    // Policy file removed → the handler does nothing, so the prompt is untouched.
    rmSync(path, { force: true });
    assert.equal(await handlers.before_agent_start?.({ systemPromptOptions: {} }), undefined);
  });
});
