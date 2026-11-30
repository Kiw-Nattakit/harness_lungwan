/**
 * ChatView — native web chat for one target container.
 *
 * This is the only surface: the operator reads and answers inside the web page,
 * attaches workspace files with `@`, uploads attachments, and answers pi
 * extension dialogs. No terminal is rendered anywhere.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { useChat } from "../hooks/useChat";
import { uploadFile, formatBytes } from "../lib/files";
import { FileBrowser } from "./FileBrowser";
import { UiDialog } from "./UiDialog";
import {
  blocksOf,
  contentToText,
  type AgentMessage,
  type ContentBlock,
  type PromptImage,
  type ThinkingBlock,
  type ToolCallBlock,
  type ToolRun,
} from "../lib/chat";
import { CodeBlock, RichText } from "./RichText";
import { ModelPicker } from "./ModelPicker";
import { ContextMeter } from "./ContextMeter";
import { Switch } from "./Switch";

type PendingImage = { id: string; dataUrl: string; block: PromptImage };

type Props = {
  target: string;
  onOpenSettings?: () => void;
  /** True when the git panel is currently showing *this* container. */
  gitActive?: boolean;
  /** Opens the git panel for this container, or closes it if already showing. */
  onToggleGit?: () => void;
};

export function ChatView({ target, onOpenSettings, gitActive, onToggleGit }: Props) {
  const chat = useChat(target);
  const [draft, setDraft] = useState("");
  const [browserOpen, setBrowserOpen] = useState(false);
  const [uploading, setUploading] = useState<string | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [images, setImages] = useState<PendingImage[]>([]);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const stickRef = useRef(true);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const results = useMemo(() => {
    const map = new Map<string, AgentMessage>();
    for (const message of chat.messages) {
      if (message.role === "toolResult" && message.toolCallId) map.set(message.toolCallId, message);
    }
    return map;
  }, [chat.messages]);

  const visible = useMemo(
    () => chat.messages.filter((m) => m.role !== "system" && m.role !== "toolResult"),
    [chat.messages],
  );

  const onScroll = useCallback(() => {
    const el = scrollerRef.current;
    if (!el) return;
    stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
  }, []);

  // Follow new output only while the user is already at the bottom.
  useEffect(() => {
    const el = scrollerRef.current;
    if (!el || !stickRef.current) return;
    el.scrollTop = el.scrollHeight;
  }, [visible, chat.live, chat.tools]);

  useEffect(() => {
    stickRef.current = true;
    const el = scrollerRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [target]);

  /** Insert an @path mention at the caret. */
  const insertMention = (pathText: string) => {
    const el = textareaRef.current;
    const mention = `@${pathText}`;
    const marker = draft.lastIndexOf("@");
    if (el && marker >= 0) {
      const before = draft.slice(0, marker);
      const after = draft.slice(el.selectionStart ?? draft.length);
      setDraft(`${before}${mention} ${after}`.replace(/\s+$/, " "));
    } else {
      setDraft((d) => (d ? `${d} ${mention} ` : `${mention} `));
    }
    setBrowserOpen(false);
    requestAnimationFrame(() => textareaRef.current?.focus());
  };

  const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
  const MAX_IMAGES = 4;

  /** Read an image File into the shape pi accepts, or report why not. */
  const addImage = (file: File) => {
    if (!file.type.startsWith("image/")) return false;
    if (file.size > MAX_IMAGE_BYTES) {
      setUploadError(`รูปใหญ่เกิน 5 MB (${formatBytes(file.size)})`);
      return true;
    }
    if (images.length >= MAX_IMAGES) {
      setUploadError(`แนบได้สูงสุด ${MAX_IMAGES} รูป`);
      return true;
    }
    setUploadError(null);
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result ?? "");
      const comma = result.indexOf(",");
      if (comma < 0) return;
      setImages((prev) =>
        prev.length >= MAX_IMAGES
          ? prev
          : [
              ...prev,
              {
                id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
                dataUrl: result,
                block: { type: "image", data: result.slice(comma + 1), mimeType: file.type },
              },
            ],
      );
    };
    reader.readAsDataURL(file);
    return true;
  };

  const attach = async (file: File) => {
    // An image goes straight into the prompt instead of staging a file.
    if (addImage(file)) {
      setUploadError(null);
      return;
    }
    setUploading(file.name);
    setUploadError(null);
    try {
      const staged = await uploadFile(target, file);
      setDraft((d) => `${d}${d && !d.endsWith(" ") ? " " : ""}@${staged.path} `);
      requestAnimationFrame(() => textareaRef.current?.focus());
    } catch (err) {
      setUploadError((err as Error).message);
    } finally {
      setUploading(null);
    }
  };

  // pi's Model object reports which inputs it accepts; DeepSeek, Groq and most
  // local models are text-only, and pi silently drops the image for those.
  const supportsImages = chat.state?.model?.input?.includes("image") ?? false;

  const submit = () => {
    const text = draft.trim();
    const blocks = images.map((image) => image.block);
    if (!text && blocks.length === 0) return;
    const ok = chat.isStreaming
      ? chat.prompt(text, "steer", blocks)
      : chat.prompt(text, undefined, blocks);
    if (ok) {
      setDraft("");
      setImages([]);
      setUploadError(null);
      stickRef.current = true;
      const el = textareaRef.current;
      if (el) el.style.height = "auto";
    }
  };

  const streaming = chat.isStreaming;
  // Shown as a dot; the words survive as the tooltip / aria-label.
  const statusText =
    chat.connection === "connecting"
      ? "กำลังเชื่อมต่อ…"
      : chat.connection === "error"
        ? "ขาดการเชื่อมต่อ"
        : chat.isCompacting
          ? "กำลังสรุปบริบท…"
          : streaming
            ? chat.pending > 0
              ? `กำลังทำงาน · คิว ${chat.pending}`
              : "กำลังทำงาน…"
            : "พร้อม";
  const statusDot =
    chat.connection === "error" || chat.connection === "closed"
      ? "dot-off"
      : chat.connection === "connecting"
        ? "dot-wait"
        : streaming || chat.isCompacting
          ? "dot-busy"
          : "dot-on";

  return (
    <div className="chat">
        <header className="chat-top">
        <div className="chat-id">
          <span className="chat-target">{target}</span>
          <span
            className={`dot ${statusDot}`}
            role="status"
            aria-label={statusText}
            title={statusText}
          />
        </div>
        <div className="chat-meta">
          {onToggleGit && (
            <button
              type="button"
              className={`btn btn-xs${gitActive ? " btn-on" : " btn-ghost"}`}
              onClick={onToggleGit}
              aria-pressed={Boolean(gitActive)}
              title={
                gitActive
                  ? "ซ่อนแผง Git ของ container นี้"
                  : `เปิดแผง Git ของ ${target}`
              }
            >
              Git
            </button>
          )}
          <button
            type="button"
            className="btn btn-xs btn-ghost"
            onClick={chat.compact}
            disabled={chat.connection !== "open" || streaming || chat.isCompacting}
            title="สรุปบริบทเดิมให้สั้นลงตอนนี้ (pi จะสรุปและแทนที่ข้อความเก่า)"
          >
            {chat.isCompacting ? "กำลังย่อ…" : "Compact"}
          </button>
          <ModelPicker
            models={chat.models}
            current={chat.state?.model ?? null}
            disabled={chat.connection !== "open"}
            onSelect={chat.chooseModel}
            onOpenSettings={onOpenSettings}
          />
        </div>
      </header>

      {chat.error && (
        <div className="chat-error" role="alert">
          <span>
            {chat.error}
            {/model not found/i.test(chat.error) && (
              <em className="err-hint">
                {" "}
                — pi ยังไม่เห็น model นี้ ให้รีสตาร์ทแชท (จะโหลด models.json ใหม่)
              </em>
            )}
          </span>
          {/* Recovery actions only make sense for a broken connection or a
              stale model catalog. A refusal such as "Nothing to compact" just
              needs to be read. */}
          {(chat.connection !== "open" || /model not found/i.test(chat.error ?? "")) && (
            <>
              <button type="button" className="btn btn-ghost btn-xs" onClick={chat.restart}>
                รีสตาร์ทแชท
              </button>
              <button type="button" className="btn btn-ghost btn-xs" onClick={chat.reconnect}>
                เชื่อมต่อใหม่
              </button>
            </>
          )}
        </div>
      )}

      <div className="chat-scroll" ref={scrollerRef} onScroll={onScroll}>
        {visible.length === 0 && !chat.live ? (
          <div className="chat-empty">
            <div className="chat-empty-icon" aria-hidden>
              ✦
            </div>
            <h2>เริ่มคุยกับ pi ใน {target}</h2>
            <p>
              พิมพ์คำสั่งด้านล่างได้เลย — pi รันอยู่ใน container นี้ ใช้ workspace
              เดียวกัน ไม่มีอะไรถูกคัดลอกออกมา
            </p>
            <div className="chat-seeds">
              {["ดูโครงสร้างโปรเจกต์นี้ให้หน่อย", "มีอะไรค้างอยู่บ้าง", "รันเทสทั้งหมด"].map((s) => (
                <button
                  key={s}
                  type="button"
                  className="seed"
                  onClick={() => {
                    setDraft(s);
                    textareaRef.current?.focus();
                  }}
                >
                  {s}
                </button>
              ))}
            </div>
          </div>
        ) : (
          <>
            {visible.map((message, index) => (
              <MessageRow
                key={`${message.timestamp ?? index}-${message.role}-${index}`}
                message={message}
                results={results}
                tools={chat.tools}
              />
            ))}
            {chat.live && (
              <MessageRow
                message={chat.live}
                results={results}
                tools={chat.tools}
                streaming
              />
            )}
            {streaming && !chat.live && (
              <div className="typing" aria-live="polite">
                <span />
                <span />
                <span />
              </div>
            )}
          </>
        )}
      </div>

      <div className="composer">
        {images.length > 0 && (
          <div className="composer-images">
            {images.map((image) => (
              <div className="shot" key={image.id}>
                <img src={image.dataUrl} alt="แนบรูป" />
                <button
                  type="button"
                  className="shot-remove"
                  onClick={() => setImages((prev) => prev.filter((i) => i.id !== image.id))}
                  title="ลบรูปนี้"
                  aria-label="ลบรูปนี้"
                >
                  ✕
                </button>
              </div>
            ))}
          </div>
        )}
        <div className="composer-inner">
          <textarea
            ref={textareaRef}
            className="composer-input"
            value={draft}
            placeholder={
              streaming
                ? "pi กำลังทำงาน — พิมพ์เพื่อส่งเป็นคำสั่งแทรก (steer) หรือกด Stop ก่อน"
                : "พิมพ์ข้อความ… (Enter ส่ง, Shift+Enter ขึ้นบรรทัดใหม่)"
            }
            rows={1}
            onChange={(e) => {
              const value = e.target.value;
              const caret = e.currentTarget.selectionStart ?? value.length;
              setDraft(value);
              const el = e.currentTarget;
              el.style.height = "auto";
              el.style.height = `${Math.min(el.scrollHeight, 220)}px`;
              // "@" at a word boundary opens the workspace browser.
              if (value[caret - 1] === "@" && (caret === 1 || /\s/.test(value[caret - 2] ?? ""))) {
                setBrowserOpen(true);
              }
            }}
            onPaste={(e) => {
              const pasted = Array.from(e.clipboardData.files).filter((f) =>
                f.type.startsWith("image/"),
              );
              if (pasted.length === 0) return; // plain text paste: leave it alone
              e.preventDefault();
              for (const file of pasted) addImage(file);
            }}
            onDrop={(e) => {
              const dropped = Array.from(e.dataTransfer.files);
              if (dropped.length === 0) return;
              e.preventDefault();
              for (const file of dropped) {
                if (!addImage(file)) void attach(file);
              }
            }}
            onDragOver={(e) => {
              if (e.dataTransfer.types.includes("Files")) e.preventDefault();
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                submit();
              }
            }}
          />
          <div className="composer-actions">
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => fileInputRef.current?.click()}
              disabled={uploading !== null || chat.connection !== "open"}
              title="แนบไฟล์ให้ pi อ่าน"
            >
              {uploading ? "…" : "📎"}
            </button>
            <button
              type="button"
              className={`btn ${streaming ? "btn-ghost" : "btn-primary"}`}
              onClick={submit}
              disabled={!draft.trim() || chat.connection !== "open"}
              title={streaming ? "ส่งเป็นคำสั่งแทรก" : "ส่ง"}
            >
              {streaming ? "Steer" : "Send"}
            </button>
            {streaming && (
              <button type="button" className="btn btn-danger" onClick={chat.abort} title="หยุด">
                Stop
              </button>
            )}
          </div>
        </div>
        {images.length > 0 && !supportsImages && (
          <div className="attach-warn">
            model ที่เลือกอ่านรูปไม่ได้ — รูปจะถูกตัดออก เปลี่ยนไปใช้ model ที่รองรับ
            (Gemini / GPT / Claude) ก่อนส่ง
          </div>
        )}
        <div className="composer-foot">
          <ContextMeter stats={chat.stats} isCompacting={chat.isCompacting} />
          <span className="foot-divider" aria-hidden />
          <Switch
            checked={chat.state?.autoCompactionEnabled !== false}
            disabled={chat.connection !== "open"}
            onChange={(next) => chat.setAutoCompaction(next)}
            label="auto-compact"
            title="ให้ pi สรุปบริบทอัตโนมัติเมื่อใกล้เต็ม context window"
          />
        </div>
        <input
          ref={fileInputRef}
          type="file"
          hidden
          accept="*/*"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (file) void attach(file);
          }}
        />
        {(uploading || uploadError) && (
          <div className="attach-note">
            {uploading ? `กำลังอัปโหลด ${uploading}…` : uploadError}
          </div>
        )}
      </div>

      {browserOpen && (
        <FileBrowser
          target={target}
          onPick={(picked) => insertMention(picked)}
          onClose={() => setBrowserOpen(false)}
        />
      )}

      {chat.dialog && <UiDialog request={chat.dialog} onRespond={chat.respond} />}
    </div>
  );
}

function MessageRow({
  message,
  results,
  tools,
  streaming,
}: {
  message: AgentMessage;
  results: Map<string, AgentMessage>;
  tools: Record<string, ToolRun>;
  streaming?: boolean;
}) {
  if (message.role === "user") {
    return (
      <div className="row row-user">
        <div className="bubble bubble-user">{contentToText(message.content)}</div>
      </div>
    );
  }

  if (message.role === "bashExecution") {
    return (
      <div className="row row-assistant">
        <div className="card-block">
          <div className="card-block-head">
            <span className="tool-name">bash</span>
            <code className="tool-cmd">{message.command}</code>
            <span className={message.exitCode ? "tool-fail" : "tool-ok"}>
              exit {message.exitCode ?? 0}
            </span>
          </div>
          <CodeBlock code={message.output ?? ""} lang="text" />
        </div>
      </div>
    );
  }

  if (message.role === "compactionSummary" || message.role === "branchSummary") {
    return (
      <div className="row row-note">
        <div className="note">
          สรุปบริบทที่ถูกบีบอัด
          {typeof message.tokensBefore === "number" ? ` · ${message.tokensBefore} tokens` : ""}
          <div className="note-body">
            <RichText text={message.summary ?? ""} />
          </div>
        </div>
      </div>
    );
  }

  if (message.role !== "assistant") {
    return null;
  }

  const blocks = blocksOf(message);
  const visibleBlocks = blocks.filter(visibleBlock);

  if (visibleBlocks.length === 0 && !streaming) return null;

  return (
    <div className="row row-assistant">
      <div className="assistant-body">
        {visibleBlocks.map((block, index) => {
          if (block.type === "text") {
            const text = (block as { text: string }).text;
            return (
              <div className="assistant-text" key={index}>
                <RichText text={text} />
              </div>
            );
          }
          if (block.type === "thinking") {
            const text = (block as ThinkingBlock).thinking;
            if (!text.trim()) return null;
            return <ThinkingView key={index} text={text} streaming={streaming} />;
          }
          if (block.type === "toolCall") {
            const call = block as ToolCallBlock;
            return (
              <ToolCard
                key={call.id || index}
                call={call}
                run={tools[call.id]}
                result={results.get(call.id)}
              />
            );
          }
          return null;
        })}
        {streaming && <span className="caret" aria-hidden />}
        {message.stopReason === "error" && message.errorMessage && (
          <div className="chat-error inline">{message.errorMessage}</div>
        )}
      </div>
    </div>
  );
}

/**
 * Unknown blocks are dropped. Thinking is rendered, but collapsed: the reasoning
 * is available inline without pushing the actual answer down the screen.
 */
function visibleBlock(block: ContentBlock): boolean {
  return block.type === "text" || block.type === "toolCall" || block.type === "thinking";
}

function ThinkingView({ text, streaming }: { text: string; streaming?: boolean }) {
  const [open, setOpen] = useState(false);
  const firstLine = text.trim().split("\n")[0] ?? "";
  const preview = firstLine.length > 90 ? `${firstLine.slice(0, 90)}…` : firstLine;

  return (
    <div className={`think${open ? " think-open" : ""}`}>
      <button
        type="button"
        className="think-head"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
      >
        <span className="think-chevron" aria-hidden>
          {open ? "▾" : "▸"}
        </span>
        <span className="think-label">thinking</span>
        {!open && <span className="think-preview">{preview}</span>}
        {streaming && <span className="think-pulse" aria-label="กำลังคิด" />}
      </button>
      {open && <div className="think-body">{text}</div>}
    </div>
  );
}

function ToolCard({
  call,
  run,
  result,
}: {
  call: ToolCallBlock;
  run?: ToolRun;
  result?: AgentMessage;
}) {
  const [open, setOpen] = useState(false);
  const [now, setNow] = useState(0);
  const bodyRef = useRef<HTMLDivElement | null>(null);

  const output = run?.output ?? (result ? contentToText(result.content) : "");
  const isError = run?.isError ?? result?.isError ?? false;
  const running = run?.running ?? false;
  const args = run?.args ?? call.arguments;

  // Auto-expand while the tool runs so the live output is visible; the user
  // can still collapse it. Never auto-closes, so a finished result stays
  // readable after the tool settles.
  useEffect(() => {
    if (running) setOpen(true);
  }, [running]);

  // Tick the elapsed timer while running — a moving clock is the clearest
  // signal that the tool is working, not wedged.
  useEffect(() => {
    if (!running) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(timer);
  }, [running]);

  // Keep the newest output in view while it streams.
  useEffect(() => {
    const el = bodyRef.current;
    if (el && running) el.scrollTop = el.scrollHeight;
  }, [output, running]);

  const elapsed = running && run?.startedAt ? Math.max(0, now - run.startedAt) : undefined;

  return (
    <div className={`tool ${running ? "tool-running" : isError ? "tool-error" : "tool-done"}`}>
      <button type="button" className="tool-head" onClick={() => setOpen((v) => !v)}>
        <span className="tool-chevron" aria-hidden>
          {open ? "▾" : "▸"}
        </span>
        <span className="tool-name">{call.name}</span>
        <span className="tool-args">{summarizeArgs(args, call.partialArgs)}</span>
        {running && <span className="tool-spin" aria-label="running" />}
        {running && elapsed !== undefined && (
          <span className="tool-dur">{formatDuration(elapsed)}</span>
        )}
        {!running && run?.durationMs !== undefined && (
          <span className="tool-dur">{formatDuration(run.durationMs)}</span>
        )}
      </button>
      {open && (
        <div className="tool-body" ref={bodyRef}>
          {args && Object.keys(args).length > 0 && (
            <CodeBlock code={JSON.stringify(args, null, 2)} lang="json" />
          )}
          {output && <CodeBlock code={output} lang="text" />}
          {!output && running && <div className="muted">กำลังทำงาน…</div>}
          {!output && !running && <div className="muted">ไม่มีการแสดงผล</div>}
        </div>
      )}
    </div>
  );
}

function summarizeArgs(
  args: Record<string, unknown> | undefined,
  partial?: string,
): string {
  if (partial && !args) return partial.slice(0, 90);
  if (!args) return "";
  const first =
    (args.file_path as string) ??
    (args.path as string) ??
    (args.command as string) ??
    (args.pattern as string) ??
    (args.url as string) ??
    (args.tool as string);
  if (typeof first === "string") return first.length > 90 ? `${first.slice(0, 90)}…` : first;
  const keys = Object.keys(args);
  return keys.length > 0 ? `{${keys.slice(0, 4).join(", ")}}` : "";
}

function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  return `${Math.floor(ms / 60_000)}m${Math.round((ms % 60_000) / 1000)}s`;
}
