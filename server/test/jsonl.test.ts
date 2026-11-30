/**
 * JSONL framing tests — the parts a generic line reader gets wrong.
 *
 * No Docker and no pi binary needed: this is pure buffer handling.
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import { createJsonlReader } from "../src/lib/jsonl.ts";

function collect() {
  const records: Record<string, unknown>[] = [];
  const malformed: string[] = [];
  const reader = createJsonlReader(
    (r) => records.push(r),
    (line) => malformed.push(line),
  );
  return { records, malformed, reader };
}

test("splits one record per LF and ignores the trailing partial", () => {
  const { records, reader } = collect();
  reader.push('{"a":1}\n{"b":2}\n{"c"');
  assert.deepEqual(records, [{ a: 1 }, { b: 2 }]);
  reader.push(":3}\n");
  assert.deepEqual(records, [{ a: 1 }, { b: 2 }, { c: 3 }]);
});

test("accepts CRLF and strips only the CR", () => {
  const { records, reader } = collect();
  reader.push('{"type":"agent_start"}\r\n');
  assert.deepEqual(records, [{ type: "agent_start" }]);
});

test("does NOT split on U+2028 / U+2029 inside a JSON string", () => {
  const { records, reader } = collect();
  const payload = JSON.stringify({ text: "before\u2028after\u2029end" });
  reader.push(`${payload}\n`);
  assert.equal(records.length, 1);
  assert.equal(records[0]?.text, "before\u2028after\u2029end");
});

test("a multi-byte character split across chunks is not corrupted", () => {
  const { records, reader } = collect();
  const line = Buffer.from(`${JSON.stringify({ text: "ไทย" })}\n`, "utf8");
  const cut = line.indexOf(Buffer.from("ไ", "utf8")) + 1; // mid-sequence
  reader.push(line.subarray(0, cut));
  assert.equal(records.length, 0);
  reader.push(line.subarray(cut));
  assert.equal(records.length, 1);
  assert.equal(records[0]?.text, "ไทย");
});

test("empty lines are skipped; malformed JSON is reported, not thrown", () => {
  const { records, malformed, reader } = collect();
  reader.push('\n\n{"ok":true}\nnot json\n');
  assert.deepEqual(records, [{ ok: true }]);
  assert.equal(malformed.length, 1);
});

test("flush() emits a final record that arrived without an LF", () => {
  const { records, reader } = collect();
  reader.push('{"tail":1}');
  assert.equal(records.length, 0);
  reader.flush();
  assert.deepEqual(records, [{ tail: 1 }]);
});

test("arrays and primitives are not accepted as records", () => {
  const { records, reader } = collect();
  reader.push('[1,2,3]\n"str"\n42\n{"ok":1}\n');
  assert.deepEqual(records, [{ ok: 1 }]);
});
