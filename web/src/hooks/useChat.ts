/**
 * useChat — owns the WebSocket to /api/chat/:target and rebuilds the message
 * list from pi's session events.
 *
 * Why the client reconstructs instead of the server sending HTML/markdown:
 * the server stays a byte/jsoon relay (SPEC §3.2 philosophy) and the same
 * event stream can later drive other views.
 *
 * Reconnect is deliberate: the pi process lives server-side, so a reload or a
 * network blip resumes the SAME conversation. The snapshot in `open` replays
 * it.
 */

import { useCallback, useEffect, useRef, useState } from "react";

import {
  contentToText,
  type AgentMessage,
  type ChatModelOption,
  type ClientRecord,
  type ContentBlock,
  type PiState,
  type PromptImage,
  type ProviderSummary,
  type ServerRecord,
  type SessionStats,
  type ToolRun,
  type UiRequest,
  asUiRequest,
} from "../lib/chat";

export type Connection = "idle" | "connecting" | "open" | "closed" | "error";

export type ChatModel = {
  connection: Connection;
  error: string | null;
  messages: AgentMessage[];
  /** Assistant message currently streaming (not yet in `messages`). */
  live: AgentMessage | null;
  tools: Record<string, ToolRun>;
  isStreaming: boolean;
  isCompacting: boolean;
  state: PiState | null;
  pending: number;
  /** Every model the harness can offer, flattened for the picker. */
  models: ChatModelOption[];
  providers: ProviderSummary[];
  proxyReady: boolean;
  /** Blocking extension dialog waiting for an answer, if any. */
  dialog: UiRequest | null;
  /** Token + context-window usage, from pi's own session statistics. */
  stats: SessionStats | null;
};

const EMPTY: ChatModel = {
  connection: "idle",
  error: null,
  messages: [],
  live: null,
  tools: {},
  isStreaming: false,
  isCompacting: false,
  state: null,
  pending: 0,
  models: [],
  providers: [],
  proxyReady: false,
  dialog: null,
  stats: null,
};

const RECONNECT_MS = [800, 1600, 3200, 5000, 8000];

export function useChat(target: string | null) {
  const [model, setModel] = useState<ChatModel>(EMPTY);
  const wsRef = useRef<WebSocket | null>(null);
  const attemptRef = useRef(0);
  const timerRef = useRef<number | null>(null);
  const wantOpenRef = useRef(false);
  const [reconnectTick, setReconnectTick] = useState(0);

  useEffect(() => {
    if (!target) {
      setModel(EMPTY);
      return;
    }

    wantOpenRef.current = true;
    attemptRef.current = 0;
    let disposed = false;

    const clearTimer = () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };

    const connect = () => {
      if (disposed || !wantOpenRef.current) return;
      clearTimer();

      const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
      const url = `${proto}//${window.location.host}/api/chat/${encodeURIComponent(target)}`;

      setModel((prev) => ({ ...prev, connection: "connecting", error: null }));

      const ws = new WebSocket(url);
      wsRef.current = ws;

      ws.onopen = () => {
        attemptRef.current = 0;
        setModel((prev) => ({ ...prev, connection: "open", error: null }));
      };

      ws.onmessage = (ev) => {
        if (typeof ev.data !== "string") return;
        let record: ServerRecord;
        try {
          record = JSON.parse(ev.data) as ServerRecord;
        } catch {
          return;
        }
        setModel((prev) => applyRecord(prev, record));
      };

      ws.onclose = (ev) => {
        if (wsRef.current === ws) wsRef.current = null;
        // A superseded effect run (target switch / reconnect) must not clobber
        // the new socket's state with a stale "closed".
        if (disposed) return;
        if (!wantOpenRef.current || ev.code === 1000) {
          setModel((prev) => ({ ...prev, connection: "closed" }));
          return;
        }
        setModel((prev) => ({
          ...prev,
          connection: "error",
          error: closeReason(ev),
        }));
        const delay = RECONNECT_MS[Math.min(attemptRef.current, RECONNECT_MS.length - 1)] ?? 8000;
        attemptRef.current += 1;
        timerRef.current = window.setTimeout(connect, delay);
      };

      ws.onerror = () => {
        setModel((prev) => ({ ...prev, error: prev.error ?? "การเชื่อมต่อขาดหาย" }));
      };
    };

    connect();

    return () => {
      disposed = true;
      wantOpenRef.current = false;
      clearTimer();
      const ws = wsRef.current;
      wsRef.current = null;
      if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
        ws.close(1000, "leaving");
      }
    };
  }, [target, reconnectTick]);

  const send = useCallback((record: ClientRecord) => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return false;
    ws.send(JSON.stringify(record));
    return true;
  }, []);

  const prompt = useCallback(
    (message: string, mode?: "steer" | "followUp", images?: PromptImage[]) => {
      const text = message.trim();
      // An image-only message is valid; a blank text-only one is not.
      if (!text && (!images || images.length === 0)) return false;
      const record: ClientRecord = { kind: "prompt", message: text };
      if (mode) record.mode = mode;
      if (images && images.length > 0) record.images = images;
      return send(record);
    },
    [send],
  );

  const chooseModel = useCallback(
    (provider: string, modelId: string) => send({ kind: "set_model", provider, modelId }),
    [send],
  );

  const respond = useCallback(
    (
      id: string,
      answer: { value?: string; confirmed?: boolean; cancelled?: boolean },
    ) => {
      send({ kind: "ui_response", id, ...answer });
      setModel((prev) => (prev.dialog?.id === id ? { ...prev, dialog: null } : prev));
    },
    [send],
  );

  const compact = useCallback(() => send({ kind: "compact" }), [send]);
  const setAutoCompaction = useCallback(
    (enabled: boolean) => send({ kind: "set_auto_compaction", enabled }),
    [send],
  );
  const restart = useCallback(() => send({ kind: "restart" }), [send]);
  const abort = useCallback(() => send({ kind: "abort" }), [send]);
  const refresh = useCallback(() => send({ kind: "refresh" }), [send]);
  const reconnect = useCallback(() => {
    attemptRef.current = 0;
    setReconnectTick((n) => n + 1);
  }, []);

  return {
    ...model,
    prompt,
    abort,
    chooseModel,
    compact,
    setAutoCompaction,
    restart,
    refresh,
    reconnect,
    respond,
  };
}

function closeReason(ev: CloseEvent): string {
  if (ev.code === 4403) return "container นี้ไม่อยู่ใน allowlist";
  if (ev.code === 1000) return "";
  // The server sends a human-readable reason (e.g. after restarting pi to pick
  // up a new model list) — prefer it over a generic guess.
  if (ev.reason) return ev.reason;
  if (ev.code === 4401) return "ต้องเข้าสู่ระบบใหม่ (session หมดอายุ)";
  return ev.code === 4500 ? "เชื่อมต่อ pi ไม่ได้" : `ปิดการเชื่อมต่อ (${ev.code})`;
}

/** Fold one server record into the model. Pure, so it is easy to reason about. */
function applyRecord(prev: ChatModel, record: ServerRecord): ChatModel {
  if (record.kind === "snapshot") {
    const state = record.state ?? {};
    return {
      ...prev,
      connection: prev.connection === "idle" ? "open" : prev.connection,
      messages: record.messages.filter((m) => m.role !== "system"),
      live: null,
      isStreaming: Boolean(state.isStreaming),
      isCompacting: Boolean(state.isCompacting),
      pending: state.pendingMessageCount ?? 0,
      state,
      stats: record.stats ?? prev.stats,
      models: record.models ?? prev.models,
      providers: record.providers ?? prev.providers,
      proxyReady: record.proxyReady ?? prev.proxyReady,
      error: prev.connection === "error" ? prev.error : null,
    };
  }

  if (record.kind === "stats") {
    return { ...prev, stats: record.stats };
  }

  if (record.kind === "alive") {
    return { ...prev, isStreaming: record.isStreaming };
  }

  if (record.kind === "error") {
    return { ...prev, error: record.message };
  }

  const event = record.event;
  const type = typeof event.type === "string" ? event.type : "";

  if (type === "extension_ui_request") {
    const dialog = asUiRequest(event);
    return dialog ? { ...prev, dialog } : prev;
  }

  switch (type) {
    case "agent_start":
      return { ...prev, isStreaming: true };

    case "agent_settled": {
      // Normally `message_end` already moved the live message into `messages`,
      // but never drop it if the settle raced ahead of it.
      const messages = prev.live ? [...prev.messages, prev.live] : prev.messages;
      return { ...prev, isStreaming: false, live: null, messages };
    }

    case "message_start": {
      const message = event.message as AgentMessage | undefined;
      if (!message) return prev;
      if (message.role === "assistant") return { ...prev, live: message };
      if (message.role === "system") return prev;
      // A user message echoed back by pi: avoid duplicating an optimistic one.
      if (message.role === "user") return { ...prev, messages: [...prev.messages, message] };
      return { ...prev, messages: [...prev.messages, message] };
    }

    case "message_update": {
      const delta = event.assistantMessageEvent as Record<string, unknown> | undefined;
      if (!delta) return prev;
      const live = prev.live ?? {
        role: "assistant",
        content: [] as ContentBlock[],
        timestamp: Date.now(),
      };
      return { ...prev, live: applyAssistantDelta(live, delta) };
    }

    case "message_end": {
      const message = event.message as AgentMessage | undefined;
      if (!message) return prev;
      if (message.role === "system") return prev;
      if (message.role === "assistant") {
        return { ...prev, messages: [...prev.messages, message], live: null };
      }
      if (message.role === "user") {
        // Already appended on message_start.
        return prev;
      }
      return { ...prev, messages: [...prev.messages, message] };
    }

    case "tool_execution_start": {
      const id = String(event.toolCallId ?? "");
      if (!id) return prev;
      const run: ToolRun = {
        id,
        name: String(event.toolName ?? "tool"),
        args: (event.args as Record<string, unknown>) ?? undefined,
        output: "",
        isError: false,
        running: true,
        startedAt: Date.now(),
      };
      return { ...prev, tools: { ...prev.tools, [id]: run } };
    }

    case "tool_execution_update": {
      const id = String(event.toolCallId ?? "");
      const existing = prev.tools[id];
      if (!existing) return prev;
      const text = contentToText((event.partialResult as Record<string, unknown>)?.content);
      return { ...prev, tools: { ...prev.tools, [id]: { ...existing, output: text || existing.output } } };
    }

    case "tool_execution_end": {
      const id = String(event.toolCallId ?? "");
      const existing = prev.tools[id];
      const text = contentToText((event.result as Record<string, unknown>)?.content);
      const run: ToolRun = {
        id,
        name: String(event.toolName ?? existing?.name ?? "tool"),
        args: existing?.args,
        output: text || existing?.output || "",
        isError: Boolean(event.isError),
        running: false,
        startedAt: existing?.startedAt ?? Date.now(),
        durationMs: typeof event.durationMs === "number" ? event.durationMs : undefined,
      };
      return { ...prev, tools: { ...prev.tools, [id]: run } };
    }

    case "queue_update": {
      const steering = Array.isArray(event.steering) ? event.steering.length : 0;
      const followUp = Array.isArray(event.followUp) ? event.followUp.length : 0;
      return { ...prev, pending: steering + followUp };
    }

    case "compaction_start":
      return { ...prev, isCompacting: true };

    case "compaction_end":
      return { ...prev, isCompacting: false };

    case "auto_retry_start":
      return {
        ...prev,
        error: `กำลังลองใหม่ (${String(event.attempt ?? "?")}/${String(event.maxAttempts ?? "?")})${
          event.errorMessage ? ` — ${String(event.errorMessage)}` : ""
        }`,
      };

    case "auto_retry_end":
      return event.success === false
        ? { ...prev, error: String(event.finalError ?? "การลองใหม่ล้มเหลว") }
        : prev;

    default:
      return prev;
  }
}

/** Apply one `assistantMessageEvent` delta to the in-flight assistant message. */
function applyAssistantDelta(message: AgentMessage, delta: Record<string, unknown>): AgentMessage {
  const blocks = [...(Array.isArray(message.content) ? (message.content as ContentBlock[]) : [])];
  const index = typeof delta.contentIndex === "number" ? delta.contentIndex : 0;
  const kind = String(delta.type ?? "");

  const ensure = (factory: () => ContentBlock): void => {
    while (blocks.length <= index) blocks.push({ type: "text", text: "" });
    if (!blocks[index]) blocks[index] = factory();
  };

  switch (kind) {
    case "text_start":
      blocks[index] = { type: "text", text: "" };
      break;
    case "text_delta": {
      ensure(() => ({ type: "text", text: "" }));
      const current = blocks[index] as ContentBlock;
      const text = current.type === "text" ? current.text : "";
      blocks[index] = { type: "text", text: text + String(delta.delta ?? "") };
      break;
    }
    case "text_end":
      blocks[index] = { type: "text", text: String(delta.content ?? "") };
      break;

    case "thinking_start":
      blocks[index] = { type: "thinking", thinking: "" };
      break;
    case "thinking_delta": {
      ensure(() => ({ type: "thinking", thinking: "" }));
      const current = blocks[index] as ContentBlock;
      const thinking = current.type === "thinking" ? current.thinking : "";
      blocks[index] = { type: "thinking", thinking: thinking + String(delta.delta ?? "") };
      break;
    }
    case "thinking_end":
      blocks[index] = { type: "thinking", thinking: String(delta.content ?? "") };
      break;

    case "toolcall_start":
      blocks[index] = {
        type: "toolCall",
        id: String(delta.id ?? ""),
        name: String(delta.toolName ?? "tool"),
        arguments: {},
        partialArgs: "",
      };
      break;
    case "toolcall_delta": {
      const current = blocks[index] as ContentBlock;
      if (current?.type !== "toolCall") break;
      blocks[index] = {
        ...current,
        partialArgs: (current.partialArgs ?? "") + String(delta.delta ?? ""),
      };
      break;
    }
    case "toolcall_end": {
      const call = delta.toolCall as Record<string, unknown> | undefined;
      blocks[index] = {
        type: "toolCall",
        id: String(call?.id ?? (blocks[index] as { id?: string })?.id ?? ""),
        name: String(call?.name ?? (blocks[index] as { name?: string })?.name ?? "tool"),
        arguments: (call?.arguments as Record<string, unknown>) ?? {},
      };
      break;
    }
    default:
      break;
  }

  return { ...message, content: blocks };
}
