/**
 * Chat protocol types shared with the server (server/src/routes/chat.ts).
 *
 * These mirror pi's `AgentMessage` shapes from docs/message-types.md, but stay
 * deliberately loose: the client must tolerate content blocks it does not know
 * about rather than crash on them.
 */

export type TextBlock = { type: "text"; text: string };
export type ThinkingBlock = { type: "thinking"; thinking: string; redacted?: boolean };
export type ToolCallBlock = {
  type: "toolCall";
  id: string;
  name: string;
  arguments?: Record<string, unknown>;
  /** Raw streamed argument text before `toolcall_end` supplies the object. */
  partialArgs?: string;
};
export type ImageBlock = { type: "image"; data: string; mimeType: string };
export type UnknownBlock = { type: string; [key: string]: unknown };

export type ContentBlock = TextBlock | ThinkingBlock | ToolCallBlock | ImageBlock | UnknownBlock;

export type AgentMessage = {
  role: string;
  content?: string | ContentBlock[];
  timestamp?: number;
  stopReason?: string;
  errorMessage?: string;
  // toolResult
  toolCallId?: string;
  toolName?: string;
  isError?: boolean;
  // bashExecution
  command?: string;
  output?: string;
  exitCode?: number | null;
  // summaries
  summary?: string;
  tokensBefore?: number;
};

export type PiState = {
  model?: {
    id?: string;
    name?: string;
    provider?: string;
    input?: string[];
  } | null;
  thinkingLevel?: string;
  isStreaming?: boolean;
  isCompacting?: boolean;
  sessionName?: string | null;
  sessionId?: string;
  messageCount?: number;
  pendingMessageCount?: number;
  autoCompactionEnabled?: boolean;
};

export type ToolRun = {
  id: string;
  name: string;
  args?: Record<string, unknown>;
  output: string;
  isError: boolean;
  running: boolean;
  startedAt: number;
  durationMs?: number;
};

export type ChatModelOption = {
  /** Value pi expects in set_model.provider (namespaced, e.g. "hx-anthropic"). */
  provider: string;
  providerLabel: string;
  modelId: string;
  name: string;
  contextWindow?: number;
  reasoning?: boolean;
};

export type ProviderSummary = {
  id: string;
  label: string;
  type: "openai-completions" | "anthropic-messages";
  baseUrl: string;
  enabled: boolean;
  hasKey: boolean;
  apiKeyPreview: string;
  models: { id: string; name?: string; contextWindow?: number; reasoning?: boolean }[];
};

export type ContextUsage = {
  tokens: number | null;
  contextWindow: number;
  percent: number | null;
};

export type SessionStats = {
  tokens?: { input: number; output: number; cacheRead: number; cacheWrite: number; total: number };
  cost?: number;
  userMessages?: number;
  assistantMessages?: number;
  toolCalls?: number;
  totalMessages?: number;
  contextUsage?: ContextUsage;
};

export type ServerRecord =
  | {
      kind: "snapshot";
      state: PiState;
      messages: AgentMessage[];
      providers?: ProviderSummary[];
      models?: ChatModelOption[];
      proxyReady?: boolean;
      stats?: SessionStats | null;
    }
  | { kind: "stats"; stats: SessionStats }
  | { kind: "event"; event: Record<string, unknown> }
  | { kind: "error"; code: string; message: string }
  | { kind: "alive"; isStreaming: boolean };

/** A blocking extension dialog request (docs/rpc-extension-ui.md). */
export type UiMethod = "select" | "confirm" | "input" | "editor";

export type UiRequest = {
  id: string;
  method: UiMethod;
  title?: string;
  message?: string;
  placeholder?: string;
  options?: string[];
};

const DIALOG_METHODS = new Set<string>(["select", "confirm", "input", "editor"]);

export function asUiRequest(event: Record<string, unknown>): UiRequest | null {
  const method = typeof event.method === "string" ? event.method : "";
  const id = typeof event.id === "string" ? event.id : "";
  if (!id || !DIALOG_METHODS.has(method)) return null;
  return {
    id,
    method: method as UiMethod,
    title: typeof event.title === "string" ? event.title : undefined,
    message: typeof event.message === "string" ? event.message : undefined,
    placeholder: typeof event.placeholder === "string" ? event.placeholder : undefined,
    options: Array.isArray(event.options)
      ? event.options.filter((o): o is string => typeof o === "string")
      : undefined,
  };
}

/** An image handed to pi with the prompt (pi's ImageContent). */
export type PromptImage = { type: "image"; data: string; mimeType: string };

export type ClientRecord =
  | { kind: "prompt"; message: string; mode?: "steer" | "followUp"; images?: PromptImage[] }
  | { kind: "abort" }
  | { kind: "refresh" }
  | { kind: "set_model"; provider: string; modelId: string }
  /** Drop and respawn the pi process (reloads models.json). */
  | { kind: "restart" }
  | { kind: "compact"; instructions?: string }
  | { kind: "set_auto_compaction"; enabled: boolean }
  | {
      kind: "ui_response";
      id: string;
      value?: string;
      confirmed?: boolean;
      cancelled?: boolean;
    };

/** Flatten a tool result / message content into plain text for display. */
export function contentToText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const out: string[] = [];
  for (const block of content) {
    if (!block || typeof block !== "object") continue;
    const b = block as Record<string, unknown>;
    if (b.type === "text" && typeof b.text === "string") out.push(b.text);
  }
  return out.join("\n");
}

/** Text blocks of an assistant/user message. */
export function blocksOf(message: AgentMessage): ContentBlock[] {
  if (typeof message.content === "string") {
    return message.content ? [{ type: "text", text: message.content }] : [];
  }
  return Array.isArray(message.content) ? (message.content as ContentBlock[]) : [];
}
