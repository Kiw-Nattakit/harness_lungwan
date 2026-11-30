/**
 * PiRpc tests — command/response correlation and streaming-state tracking.
 *
 * The transport is faked with a Writable and a reader we drive by hand, so no
 * Docker daemon and no pi binary are required.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { PassThrough } from "node:stream";

import { PiRpc, type RpcRecord } from "../src/lib/pi-rpc.ts";

/** Build a PiRpc whose stdin is captured and whose stdout we push manually. */
function fixture() {
  const stdin = new PassThrough();
  const written: Record<string, unknown>[] = [];
  stdin.on("data", (chunk: Buffer) => {
    for (const line of chunk.toString("utf8").split("\n")) {
      if (line.trim()) written.push(JSON.parse(line));
    }
  });
  const rpc = new PiRpc(stdin);
  const respond = (record: RpcRecord) => rpc.reader.push(`${JSON.stringify(record)}\n`);
  return { rpc, written, respond };
}

test("send() writes one JSONL command with an id and resolves from the response", async () => {
  const { rpc, written, respond } = fixture();
  const pending = rpc.send({ type: "get_state" });

  assert.equal(written.length, 1);
  assert.equal(written[0]?.type, "get_state");
  assert.equal(typeof written[0]?.id, "string");

  respond({
    id: written[0]?.id,
    type: "response",
    command: "get_state",
    success: true,
    data: { isStreaming: false, sessionId: "abc" },
  });

  const data = await pending;
  assert.equal(data.sessionId, "abc");
});

test("a failed response rejects with pi's error text", async () => {
  const { rpc, written, respond } = fixture();
  const pending = rpc.send({ type: "set_model", model: "nope" });
  respond({
    id: written[0]?.id,
    type: "response",
    command: "set_model",
    success: false,
    error: "Model not found",
  });
  await assert.rejects(pending, /Model not found/);
});

test("responses are matched by id, not arrival order", async () => {
  const { rpc, written, respond } = fixture();
  const first = rpc.send({ type: "get_state" });
  const second = rpc.send({ type: "get_messages" });

  respond({ id: written[1]?.id, type: "response", success: true, data: { messages: [1] } });
  respond({ id: written[0]?.id, type: "response", success: true, data: { sessionId: "s1" } });

  assert.deepEqual(await second, { messages: [1] });
  assert.deepEqual(await first, { sessionId: "s1" });
});

test("a response without an id (parse error) is ignored, not fatal", async () => {
  const { rpc, respond } = fixture();
  assert.doesNotThrow(() =>
    respond({ type: "response", command: "parse", success: false, error: "bad json" }),
  );
  assert.equal(rpc.closed, false);
});

test("session events are re-emitted and toggle isStreaming", async () => {
  const { rpc, respond } = fixture();
  const seen: RpcRecord[] = [];
  rpc.on("event", (e) => seen.push(e));

  assert.equal(rpc.isStreaming, false);
  respond({ type: "agent_start" });
  assert.equal(rpc.isStreaming, true);
  respond({ type: "agent_settled", aborted: false });
  assert.equal(rpc.isStreaming, false);

  assert.deepEqual(
    seen.map((e) => e.type),
    ["agent_start", "agent_settled"],
  );
});

test("prompt omits streamingBehavior when idle and adds it when streaming", async () => {
  const { rpc, written } = fixture();
  void rpc.prompt("hello").catch(() => {});
  assert.equal(written[0]?.streamingBehavior, undefined);

  rpc.isStreaming = true;
  void rpc.prompt("again").catch(() => {});
  assert.equal(written[1]?.streamingBehavior, "steer");

  void rpc.prompt("later", "followUp").catch(() => {});
  assert.equal(written[2]?.streamingBehavior, "followUp");
});

test("dispose rejects in-flight commands and refuses new ones", async () => {
  const { rpc } = fixture();
  const pending = rpc.send({ type: "get_state" });
  rpc.dispose(new Error("gone"));
  await assert.rejects(pending, /gone/);
  await assert.rejects(rpc.send({ type: "get_state" }), /closed/);
  assert.equal(rpc.closed, true);
});

test("exit is reported exactly once", () => {
  const { rpc } = fixture();
  let exits = 0;
  rpc.on("exit", () => {
    exits += 1;
  });
  rpc.markExit(null);
  rpc.markExit(null);
  assert.equal(exits, 1);
});

test("prompt forwards images as ImageContent blocks", async () => {
  const { rpc, written } = fixture();
  const image = { type: "image" as const, data: "aGVsbG8=", mimeType: "image/png" };
  void rpc.prompt("what is this?", undefined, [image]).catch(() => {});
  assert.deepEqual(written[0]?.images, [image]);
  assert.equal(written[0]?.message, "what is this?");
});

test("prompt omits images when none are given", async () => {
  const { rpc, written } = fixture();
  void rpc.prompt("hi").catch(() => {});
  assert.equal(written[0]?.images, undefined);
});

test("an image-only prompt is still a prompt", async () => {
  const { rpc, written } = fixture();
  void rpc.prompt("", undefined, [{ type: "image", data: "aGk=", mimeType: "image/jpeg" }]).catch(() => {});
  assert.equal(written[0]?.type, "prompt");
  assert.equal(Array.isArray(written[0]?.images), true);
});
