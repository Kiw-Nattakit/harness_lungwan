/**
 * WS /api/chat/:target — native web chat with `pi --mode rpc`.
 *
 * Wire protocol (TEXT frames, one JSON object each):
 *
 *   server → browser
 *     { kind: "snapshot", state, messages }   on attach / refresh
 *     { kind: "event",    event }             raw pi session event
 *     { kind: "error",    code, message }
 *     { kind: "alive",    isStreaming }        after a run settles
 *
 *   browser → server
 *     { kind: "prompt",  message, mode? }     mode: "steer" | "followUp"
 *     { kind: "abort" }
 *     { kind: "refresh" }
 *
 * No binary frames: this socket carries a JSON protocol, not terminal bytes.
 *
 * Closing this socket detaches a viewer only. The pi process stays alive until
 * CHAT_IDLE_MS with no viewers (lib/chat-session.ts).
 */

import type { WebSocket } from "ws";

import { acquireChat, resetChat } from "../lib/chat-session.ts";
import { closeCodeFor } from "../lib/ws-close.ts";
import { resolveTarget } from "../lib/targets.ts";
import {
  listProviders,
  PI_PROVIDER_PREFIX,
  type PublicProvider,
  toPublic,
} from "../lib/providers.ts";
import type { RpcRecord } from "../lib/pi-rpc.ts";

const MAX_PROMPT_BYTES = 256 * 1024;
const MAX_IMAGES = 4;
/** base64 inflates by ~4/3, so this allows ~5 MiB of image per file. */
const MAX_IMAGE_BASE64 = 7 * 1024 * 1024;
const IMAGE_MIME = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);

type PromptImage = { type: "image"; data: string; mimeType: string };

/**
 * Validate pasted/attached images. Only the shapes pi accepts are forwarded:
 * `{type:"image", data:<base64>, mimeType}`.
 */
export function parseImages(raw: unknown): { images: PromptImage[]; error: string | null } {
  if (raw === undefined || raw === null) return { images: [], error: null };
  if (!Array.isArray(raw)) return { images: [], error: "images must be an array" };
  if (raw.length > MAX_IMAGES) return { images: [], error: `too many images (max ${MAX_IMAGES})` };

  const images: PromptImage[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") return { images: [], error: "invalid image entry" };
    const item = entry as Record<string, unknown>;
    const mimeType = typeof item.mimeType === "string" ? item.mimeType : "";
    const data = typeof item.data === "string" ? item.data : "";
    if (!IMAGE_MIME.has(mimeType)) return { images: [], error: `unsupported image type: ${mimeType}` };
    if (!data || data.length > MAX_IMAGE_BASE64) return { images: [], error: "image is empty or too large" };
    if (!/^[A-Za-z0-9+/=\r\n]+$/.test(data.slice(0, 64))) {
      return { images: [], error: "image data must be base64" };
    }
    images.push({ type: "image", data, mimeType });
  }
  return { images, error: null };
}

export type ChatModelOption = {
  /** Value pi expects in `set_model.provider`. */
  provider: string;
  /** The provider's real id, for grouping in the UI. */
  providerLabel: string;
  modelId: string;
  name: string;
  contextWindow?: number;
  reasoning?: boolean;
};

/** Flatten the provider store into the picker's list. */
export function modelOptions(providers: PublicProvider[]): ChatModelOption[] {
  const out: ChatModelOption[] = [];
  for (const provider of providers) {
    if (!provider.enabled) continue;
    for (const model of provider.models) {
      out.push({
        provider: `${PI_PROVIDER_PREFIX}${provider.id}`,
        providerLabel: provider.label,
        modelId: model.id,
        name: model.name ?? model.id,
        ...(model.contextWindow ? { contextWindow: model.contextWindow } : {}),
        ...(model.reasoning ? { reasoning: true } : {}),
      });
    }
  }
  return out;
}

export function attachChat(ws: WebSocket, params: { target: string }, allowlist: string[]): void {
  let release: (() => void) | null = null;
  let detach: (() => void) | null = null;
  let closed = false;

  const send = (payload: Record<string, unknown>) => {
    if (ws.readyState === ws.OPEN && !closed) ws.send(JSON.stringify(payload));
  };

  const cleanup = () => {
    if (closed) return;
    closed = true;
    detach?.();
    detach = null;
    release?.();
    release = null;
  };

  void (async () => {
    // Allowlist first — no Docker call happens for an unlisted target (G1).
    const target = resolveTarget(params.target, allowlist);
    const handle = await acquireChat(target);

    if (closed) {
      handle.release();
      ws.close(1000, "client left during attach");
      return;
    }

    release = handle.release;
    const { rpc } = handle;

    // Buffer events that arrive between subscribe and snapshot so nothing is
    // dropped in the gap.
    let buffering = true;
    const buffered: RpcRecord[] = [];

    /** Re-read token/context statistics without touching the message list. */
    const pushStats = async () => {
      try {
        const stats = await rpc.send({ type: "get_session_stats" });
        send({ kind: "stats", stats });
      } catch {
        /* statistics are best-effort; never break the stream for them */
      }
    };

    const onEvent = (event: RpcRecord) => {
      if (buffering) {
        buffered.push(event);
        return;
      }
      send({ kind: "event", event });
      if (event.type === "agent_settled") {
        send({ kind: "alive", isStreaming: false });
        void pushStats();
      }
      if (event.type === "compaction_end") void pushStats();
    };
    const onExit = (err: Error | null) => {
      send({ kind: "error", code: "SESSION_ENDED", message: err?.message ?? "pi session ended" });
      if (ws.readyState === ws.OPEN) ws.close(4500, "pi session ended");
      cleanup();
    };

    rpc.on("event", onEvent);
    rpc.on("exit", onExit);

    detach = () => {
      rpc.off("event", onEvent);
      rpc.off("exit", onExit);
    };

    const pushSnapshot = async () => {
      const [state, messages, stats] = await Promise.all([
        rpc.getState(),
        rpc.getMessages(),
        // pi reports the same context estimate it uses for auto-compaction.
        rpc.send({ type: "get_session_stats" }).catch(() => null),
      ]);
      const providers = listProviders().map(toPublic);
      send({
        kind: "snapshot",
        state,
        messages,
        stats,
        providers,
        models: modelOptions(providers),
        // Which target this token was minted for; shown in the header.
        proxyReady: providers.some((p) => p.enabled && p.models.length > 0),
      });
    };

    try {
      await pushSnapshot();
    } catch (err) {
      send({
        kind: "error",
        code: "SNAPSHOT_FAILED",
        message: err instanceof Error ? err.message : "could not read pi state",
      });
    }

    buffering = false;
    for (const event of buffered.splice(0)) send({ kind: "event", event });

    ws.on("message", (raw) => {
      void (async () => {
        let msg: Record<string, unknown>;
        try {
          const parsed: unknown = JSON.parse(String(raw));
          if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return;
          msg = parsed as Record<string, unknown>;
        } catch {
          send({ kind: "error", code: "BAD_REQUEST", message: "expected JSON" });
          return;
        }

        const kind = msg.kind;

        if (kind === "prompt") {
          const message = typeof msg.message === "string" ? msg.message : "";
          if (Buffer.byteLength(message, "utf8") > MAX_PROMPT_BYTES) {
            send({ kind: "error", code: "PAYLOAD_TOO_LARGE", message: "message is too large" });
            return;
          }
          const parsed = parseImages(msg.images);
          if (parsed.error) {
            send({ kind: "error", code: "BAD_IMAGE", message: parsed.error });
            return;
          }
          if (!message.trim() && parsed.images.length === 0) {
            send({ kind: "error", code: "BAD_REQUEST", message: "message is required" });
            return;
          }
          const mode = msg.mode === "steer" || msg.mode === "followUp" ? msg.mode : undefined;
          try {
            await rpc.prompt(message, mode, parsed.images);
          } catch (err) {
            send({
              kind: "error",
              code: "PROMPT_FAILED",
              message: err instanceof Error ? err.message : "prompt failed",
            });
          }
          return;
        }

        if (kind === "set_model") {
          const provider = typeof msg.provider === "string" ? msg.provider : "";
          const modelId = typeof msg.modelId === "string" ? msg.modelId : "";
          const allowed = modelOptions(listProviders().map(toPublic)).some(
            (m) => m.provider === provider && m.modelId === modelId,
          );
          if (!allowed) {
            send({
              kind: "error",
              code: "MODEL_NOT_CONFIGURED",
              message: `${provider}/${modelId} is not in the provider config`,
            });
            return;
          }
          try {
            await rpc.send({ type: "set_model", provider, modelId });
            await pushSnapshot();
          } catch (err) {
            const message = err instanceof Error ? err.message : "set_model failed";
            send({ kind: "error", code: "SET_MODEL_FAILED", message });
            // "Model not found" almost always means this pi process started
            // before models.json was (re)written. Drop it so the automatic
            // reconnect spawns one that can see the model.
            if (/model not found/i.test(message)) {
              resetChat(target);
              ws.close(4500, "pi restarted to load the new model list");
            }
          }
          return;
        }

        if (kind === "restart") {
          resetChat(target);
          ws.close(4500, "restart requested");
          return;
        }

        if (kind === "models") {
          try {
            await pushSnapshot();
          } catch {
            /* snapshot errors are reported by pushSnapshot callers */
          }
          return;
        }

        if (kind === "ui_response") {
          // Answers a blocking extension dialog. Never produces a response of
          // its own, so it must not go through send().
          const id = typeof msg.id === "string" ? msg.id : "";
          if (!id) {
            send({ kind: "error", code: "BAD_REQUEST", message: "id is required" });
            return;
          }
          const record: RpcRecord = { type: "extension_ui_response", id };
          if (msg.cancelled === true) record.cancelled = true;
          else if (typeof msg.confirmed === "boolean") record.confirmed = msg.confirmed;
          else if (typeof msg.value === "string") record.value = msg.value;
          else {
            send({ kind: "error", code: "BAD_REQUEST", message: "value, confirmed or cancelled required" });
            return;
          }
          rpc.sendNoReply(record);
          return;
        }

        if (kind === "compact") {
          try {
            await rpc.compact(typeof msg.instructions === "string" ? msg.instructions : undefined);
            // Compaction rewrites history, so the message list must be re-read.
            await pushSnapshot();
          } catch (err) {
            send({
              kind: "error",
              code: "COMPACT_FAILED",
              message: err instanceof Error ? err.message : "compaction failed",
            });
          }
          return;
        }

        if (kind === "set_auto_compaction") {
          try {
            await rpc.setAutoCompaction(msg.enabled !== false);
            await pushSnapshot();
          } catch (err) {
            send({
              kind: "error",
              code: "AUTO_COMPACTION_FAILED",
              message: err instanceof Error ? err.message : "could not change auto-compaction",
            });
          }
          return;
        }

        if (kind === "abort") {
          try {
            await rpc.abort();
          } catch (err) {
            send({
              kind: "error",
              code: "ABORT_FAILED",
              message: err instanceof Error ? err.message : "abort failed",
            });
          }
          return;
        }

        if (kind === "refresh") {
          try {
            await pushSnapshot();
          } catch (err) {
            send({
              kind: "error",
              code: "SNAPSHOT_FAILED",
              message: err instanceof Error ? err.message : "could not read pi state",
            });
          }
        }
      })();
    });

    ws.on("close", cleanup);
    ws.on("error", cleanup);
  })().catch((err: unknown) => {
    cleanup();
    const message = err instanceof Error ? err.message : "chat attach failed";
    if (ws.readyState === ws.OPEN) ws.close(closeCodeFor(err), message.slice(0, 120));
  });
}
