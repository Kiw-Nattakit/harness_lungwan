/**
 * Policy store tests.
 *
 * Policy text is injected into every request, so the limits and the rendering
 * are part of the contract: an empty or disabled rule must not reach the prompt,
 * and the body must survive verbatim.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  hasActivePolicy,
  listPolicy,
  MAX_RULES,
  PolicyError,
  policyStorageStatus,
  removePolicy,
  renderPolicy,
  upsertPolicy,
  validatePolicyInput,
  type PolicyRule,
} from "../src/lib/policy.ts";

function rule(over: Partial<PolicyRule> = {}): PolicyRule {
  return {
    id: "r",
    title: "Rule",
    content: "Do the thing.",
    enabled: true,
    updatedAt: new Date(0).toISOString(),
    ...over,
  };
}

test("validate: defaults, id generation and unique ids", () => {
  const created = validatePolicyInput({ title: "Safety rules", content: "Never delete files." });
  assert.equal(created.id, "safety-rules");
  assert.equal(created.enabled, true);
  assert.ok(created.updatedAt);

  const thai = validatePolicyInput({ title: "กฎความปลอดภัย", content: "x" }, ["rule", "rule-2"]);
  assert.equal(thai.id, "rule-3");
});

test("validate: rejects empty title/content, long title and bad ids", () => {
  assert.throws(() => validatePolicyInput({ content: "x" }), PolicyError);
  assert.throws(() => validatePolicyInput({ title: "t", content: "  " }), PolicyError);
  assert.throws(
    () => validatePolicyInput({ title: "a\nb", content: "x" }),
    PolicyError,
  );
  assert.throws(
    () => validatePolicyInput({ id: "../etc", title: "t", content: "x" }),
    (err: unknown) => err instanceof PolicyError && err.code === "BAD_POLICY_ID",
  );
  assert.throws(
    () => validatePolicyInput({ title: "t", content: "x".repeat(20_001) }),
    PolicyError,
  );
});

test("renderPolicy: only enabled rules, verbatim bodies, stable heading", () => {
  assert.equal(renderPolicy([]), "");
  assert.equal(renderPolicy([rule({ enabled: false })]), "");
  assert.equal(renderPolicy([rule({ content: "   " })]), "");

  const body = "```ts\nconst a = 1;\n\n\nconst b = 2;\n```";
  const rendered = renderPolicy([
    rule({ id: "a", title: "Rule A", content: "Do A." }),
    rule({ id: "b", title: "Rule B", content: body }),
  ]);
  assert.match(rendered, /^# Operator policy\n/);
  assert.match(rendered, /## Rule A\n\nDo A\./);
  assert.ok(rendered.includes(body));
});

test("store: upsert replaces, list keeps order, removal works, limit enforced", () => {
  const dir = mkdtempSync(join(tmpdir(), "harness-policy-"));
  const previous = process.env.POLICY_FILE;
  process.env.POLICY_FILE = join(dir, "policy.json");
  try {
    assert.equal(hasActivePolicy(), false);
    assert.equal(policyStorageStatus().writable, true);

    upsertPolicy(validatePolicyInput({ id: "z", title: "Zeta", content: "z" }));
    upsertPolicy(validatePolicyInput({ id: "a", title: "Alpha", content: "a" }));
    assert.deepEqual(
      listPolicy().map((entry) => entry.id),
      ["z", "a"],
    );
    assert.equal(hasActivePolicy(), true);

    upsertPolicy(validatePolicyInput({ id: "a", title: "Alpha 2", content: "a" }));
    assert.equal(listPolicy().length, 2);
    assert.equal(listPolicy()[1]?.title, "Alpha 2");

    removePolicy("a");
    assert.deepEqual(
      listPolicy().map((entry) => entry.id),
      ["z"],
    );

    // one rule ("z") is already stored
    for (let i = 0; i < MAX_RULES - 1; i += 1) {
      upsertPolicy(rule({ id: `filler-${i}` }));
    }
    assert.throws(
      () => upsertPolicy(rule({ id: "one-too-many" })),
      (err: unknown) => err instanceof PolicyError && err.code === "TOO_MANY_RULES",
    );
  } finally {
    if (previous === undefined) delete process.env.POLICY_FILE;
    else process.env.POLICY_FILE = previous;
    rmSync(dir, { recursive: true, force: true });
  }
});
