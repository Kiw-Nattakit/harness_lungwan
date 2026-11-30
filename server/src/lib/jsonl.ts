/**
 * JSONL framing for `pi --mode rpc` (docs/rpc.md § Framing).
 *
 * Two rules that a generic line reader gets wrong and that are asserted in
 * test/jsonl.test.ts:
 *
 *   1. Split ONLY on LF. `readline` also splits on U+2028 / U+2029, which are
 *      legal inside JSON strings and would corrupt a message containing them.
 *   2. A chunk boundary can fall inside a multi-byte UTF-8 sequence, so bytes
 *      must go through a StringDecoder instead of `chunk.toString("utf8")`.
 *
 * A CR before the LF is stripped so CRLF-emitting targets still parse.
 */

import { StringDecoder } from "node:string_decoder";

export type JsonlReader = {
  /** Feed a chunk from the child's stdout. */
  push(chunk: Buffer | Uint8Array | string): void;
  /** Flush a trailing record that arrived without its LF (process exit). */
  flush(): void;
  /** Text still sitting in the buffer without a terminating LF. */
  pending(): string;
};

export function createJsonlReader(
  onRecord: (record: Record<string, unknown>) => void,
  onMalformed?: (line: string, err: unknown) => void,
): JsonlReader {
  const decoder = new StringDecoder("utf8");
  let buffer = "";

  const consume = (final: boolean) => {
    for (;;) {
      const nl = buffer.indexOf("\n");
      if (nl < 0) break;
      let line = buffer.slice(0, nl);
      buffer = buffer.slice(nl + 1);
      if (line.endsWith("\r")) line = line.slice(0, -1);
      if (line.trim() === "") continue;
      try {
        const parsed: unknown = JSON.parse(line);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          onRecord(parsed as Record<string, unknown>);
        }
      } catch (err) {
        onMalformed?.(line, err);
      }
    }
    if (final && buffer.trim() !== "") {
      const line = buffer;
      buffer = "";
      try {
        const parsed: unknown = JSON.parse(line);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          onRecord(parsed as Record<string, unknown>);
        }
      } catch (err) {
        onMalformed?.(line, err);
      }
    }
  };

  return {
    push(chunk) {
      buffer += typeof chunk === "string" ? chunk : decoder.write(Buffer.from(chunk));
      consume(false);
    },
    flush() {
      buffer += decoder.end();
      consume(true);
    },
    pending() {
      return buffer;
    },
  };
}
