/**
 * `pi --mode rpc` client — see pi/docs/rpc.md.
 *
 * Transport-agnostic: it writes JSONL to a writable (the hijacked docker exec
 * stdin) and receives records through the reader in ./jsonl.ts. Keeping it free
 * of dockerode is what makes it unit-testable without a Docker daemon.
 *
 * Responsibilities kept deliberately small:
 *   - correlate `response` records with the command `id` that produced them
 *   - track `isStreaming` from agent lifecycle events
 *   - re-emit every session event unchanged (the browser renders them)
 *
 * It never interprets prompts, tools, or content blocks.
 */

import { EventEmitter } from "node:events";
import { createJsonlReader, type JsonlReader } from "./jsonl.ts";

export type RpcRecord = Record<string, unknown>;

export type PiRpcEvents = {
  /** One session event from pi's stdout, forwarded verbatim. */
  event: [RpcRecord];
  /** stderr line (diagnostics only — never parsed as protocol). */
  stderr: [string];
  /** The transport ended or errored. */
  exit: [Error | null];
};

const DEFAULT_TIMEOUT_MS = 60_000;
// `abort` only answers once the session is idle, which can outlast a turn.
const ABORT_TIMEOUT_MS = 180_000;
// `abort_bash` is fire-and-forget best effort before `abort`; a short window so
// an unsupported/absent command never delays the real abort.
const ABORT_TOOL_TIMEOUT_MS = 5_000;

export class PiRpc extends EventEmitter<PiRpcEvents> {
  readonly reader: JsonlReader;
  /** Set from agent_start / agent_settled; `prompt` needs it to pick a mode. */
  isStreaming = false;

  private readonly pending = new Map<
    string,
    { resolve: (data: RpcRecord) => void; reject: (err: Error) => void; timer: NodeJS.Timeout }
  >();
  private readonly stdin: NodeJS.WritableStream;
  private readonly timeoutMs: number;
  private seq = 0;
  private disposed = false;
  private exitHandled = false;

  constructor(stdin: NodeJS.WritableStream, timeoutMs = DEFAULT_TIMEOUT_MS) {
    super();
    this.stdin = stdin;
    this.timeoutMs = timeoutMs;
    this.reader = createJsonlReader(
      (record) => this.handleRecord(record),
      (line, err) => {
        // Malformed stdout is a pi-side problem, not ours to crash on.
        this.emit("stderr", `malformed rpc record: ${String(err)} :: ${line.slice(0, 200)}`);
      },
    );
  }

  get closed(): boolean {
    return this.disposed;
  }

  /** Send one command and resolve with its `data`. */
  send(command: RpcRecord, timeoutOverrideMs?: number): Promise<RpcRecord> {
    if (this.disposed) return Promise.reject(new Error("pi rpc session is closed"));

    const id = `h${++this.seq}`;
    const line = `${JSON.stringify({ ...command, id })}\n`;
    const ms = timeoutOverrideMs ?? this.timeoutMs;

    return new Promise<RpcRecord>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`pi rpc timeout (${ms}ms) for '${String(command.type)}'`));
      }, ms);
      timer.unref?.();
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.stdin.write(line);
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err as Error);
      }
    });
  }

  /**
   * Write a record without waiting for a `response`.
   *
   * `extension_ui_response` is the only such record: it answers an
   * `extension_ui_request` and produces no command response, so registering a
   * pending id for it would block until the timeout.
   */
  sendNoReply(record: RpcRecord): void {
    if (this.disposed) return;
    try {
      this.stdin.write(`${JSON.stringify(record)}\n`);
    } catch {
      /* transport already gone */
    }
  }

  async getState(): Promise<RpcRecord> {
    return this.send({ type: "get_state" });
  }

  async getMessages(): Promise<RpcRecord[]> {
    const data = await this.send({ type: "get_messages" });
    const messages = data.messages;
    return Array.isArray(messages) ? (messages as RpcRecord[]) : [];
  }

  /**
   * `streamingBehavior` is mandatory while a run is in flight, so the caller
   * (the browser) picks steer or followUp and we fall back to steer.
   *
   * `images` are `ImageContent` blocks ({type,data,mimeType}); pi delivers them to
   * the model with the prompt, so a pasted screenshot needs no file on disk.
   */
  async prompt(
    message: string,
    mode?: "steer" | "followUp",
    images?: { type: "image"; data: string; mimeType: string }[],
  ): Promise<RpcRecord> {
    const command: RpcRecord = { type: "prompt", message };
    if (images && images.length > 0) command.images = images;
    if (this.isStreaming || mode) {
      const behavior = mode ?? (this.isStreaming ? "steer" : undefined);
      if (behavior) command.streamingBehavior = behavior;
    }
    return this.send(command);
  }

  /** Summarising the conversation is an LLM call — allow far longer than usual. */
  async compact(customInstructions?: string): Promise<RpcRecord> {
    const command: RpcRecord = { type: "compact" };
    if (customInstructions?.trim()) command.customInstructions = customInstructions.trim();
    return this.send(command, 300_000);
  }

  async setAutoCompaction(enabled: boolean): Promise<RpcRecord> {
    return this.send({ type: "set_auto_compaction", enabled });
  }

  async abort(): Promise<RpcRecord> {
    // A stuck tool (e.g. bash waiting on stdin) keeps the session busy, so a
    // plain `abort` would wait for idle forever. Kill the running tool first;
    // `abort_bash` is best-effort (absent on old builds, or a no-op when no
    // bash is running), so its failure must not block the abort.
    await this.send({ type: "abort_bash" }, ABORT_TOOL_TIMEOUT_MS).catch(() => {});
    return this.send({ type: "abort" }, ABORT_TIMEOUT_MS);
  }

  /** Tear down: reject in-flight commands and stop accepting writes. */
  dispose(reason: Error | null = null): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const [, entry] of this.pending) {
      clearTimeout(entry.timer);
      entry.reject(reason ?? new Error("pi rpc session closed"));
    }
    this.pending.clear();
    this.markExit(reason);
  }

  /** Report transport end exactly once. */
  markExit(reason: Error | null): void {
    if (this.exitHandled) return;
    this.exitHandled = true;
    this.isStreaming = false;
    this.emit("exit", reason);
  }

  private handleRecord(record: RpcRecord): void {
    const type = record.type;

    if (type === "response") {
      const id = record.id;
      if (typeof id !== "string") return; // parse-error response: no request id
      const entry = this.pending.get(id);
      if (!entry) return; // already timed out
      clearTimeout(entry.timer);
      this.pending.delete(id);
      if (record.success === false) {
        entry.reject(new Error(typeof record.error === "string" ? record.error : "pi command failed"));
      } else {
        const data = record.data;
        entry.resolve(data && typeof data === "object" ? (data as RpcRecord) : {});
      }
      return;
    }

    if (type === "agent_start") this.isStreaming = true;
    if (type === "agent_settled" || type === "agent_end") {
      // agent_end can be followed by retries, but a settled state is the only
      // one the composer acts on; `get_state` remains authoritative.
      if (type === "agent_settled") this.isStreaming = false;
    }

    this.emit("event", record);
  }
}
