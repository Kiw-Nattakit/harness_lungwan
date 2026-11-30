/**
 * RichText — a deliberately tiny markdown renderer.
 *
 * No dependency, no HTML injection (every node is a React element, never
 * `dangerouslySetInnerHTML`): model output is untrusted input.
 *
 * Supported: fenced code blocks (``` / ~~~), inline `code`, **bold**, and
 * paragraph/line breaks. Everything else renders literally, which is the safe
 * failure mode.
 */

import { type ReactNode } from "react";

type Piece = { kind: "text"; text: string } | { kind: "code"; text: string; lang: string };

const FENCE = /^(```|~~~)\s*([\w+-]*)\s*$/;

function splitFences(source: string): Piece[] {
  const lines = source.split("\n");
  const pieces: Piece[] = [];
  let buffer: string[] = [];
  let fence: string | null = null;
  let lang = "";
  let code: string[] = [];

  const flushText = () => {
    if (buffer.length === 0) return;
    pieces.push({ kind: "text", text: buffer.join("\n") });
    buffer = [];
  };

  for (const line of lines) {
    const match = FENCE.exec(line.trim());
    if (fence === null && match) {
      flushText();
      fence = match[1] ?? "```";
      lang = match[2] ?? "";
      code = [];
      continue;
    }
    if (fence !== null && match && match[1] === fence) {
      pieces.push({ kind: "code", text: code.join("\n"), lang });
      fence = null;
      continue;
    }
    if (fence !== null) code.push(line);
    else buffer.push(line);
  }

  // An unterminated fence still renders as code — better than dumping raw
  // backticks over the user.
  if (fence !== null) pieces.push({ kind: "code", text: code.join("\n"), lang });
  flushText();
  return pieces;
}

const INLINE = /(`[^`\n]+`|\*\*[^*\n]+\*\*)/g;

function renderInline(text: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  let last = 0;
  let i = 0;

  for (const match of text.matchAll(INLINE)) {
    const index = match.index ?? 0;
    if (index > last) nodes.push(text.slice(last, index));
    const token = match[0];
    const key = `${keyPrefix}-i${i++}`;
    if (token.startsWith("`")) {
      nodes.push(
        <code className="md-code" key={key}>
          {token.slice(1, -1)}
        </code>,
      );
    } else {
      nodes.push(<strong key={key}>{token.slice(2, -2)}</strong>);
    }
    last = index + token.length;
  }

  if (last < text.length) nodes.push(text.slice(last));
  return nodes;
}

export function RichText({ text }: { text: string }) {
  const pieces = splitFences(text);

  return (
    <>
      {pieces.map((piece, index) => {
        if (piece.kind === "code") {
          return (
            <CodeBlock key={`c${index}`} code={piece.text} lang={piece.lang} at={index} />
          );
        }
        const trimmed = piece.text.replace(/^\n+|\n+$/g, "");
        if (!trimmed) return null;
        return (
          <p className="md-p" key={`t${index}`}>
            {renderInline(trimmed, `t${index}`)}
          </p>
        );
      })}
    </>
  );
}

export function CodeBlock({ code, lang, at }: { code: string; lang: string; at?: number }) {
  return (
    <div className="md-pre" key={at}>
      <div className="md-pre-head">
        <span className="md-pre-lang">{lang || "text"}</span>
        <button
          type="button"
          className="md-copy"
          onClick={() => void navigator.clipboard?.writeText(code)}
          title="คัดลอก"
        >
          copy
        </button>
      </div>
      <pre>
        <code>{code}</code>
      </pre>
    </div>
  );
}
