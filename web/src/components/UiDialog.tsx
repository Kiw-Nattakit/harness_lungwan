/**
 * UiDialog — renders pi extension dialogs inside the chat.
 *
 * In RPC mode, `select` / `confirm` / `input` / `editor` requests **block** the
 * run until the client answers with an `extension_ui_response` carrying the same
 * id. Without this component a run would hang forever, which is why it exists
 * now that the terminal is gone.
 *
 * Fire-and-forget requests (`notify`, `setStatus`, `setWidget`, `setTitle`,
 * `set_editor_text`) are ignored: they never block.
 */

import { useEffect, useState } from "react";

import type { UiRequest } from "../lib/chat";

type Props = {
  request: UiRequest;
  onRespond: (
    id: string,
    answer: { value?: string; confirmed?: boolean; cancelled?: boolean },
  ) => void;
};

export function UiDialog({ request, onRespond }: Props) {
  const [text, setText] = useState("");

  useEffect(() => {
    setText("");
  }, [request.id]);

  const cancel = () => onRespond(request.id, { cancelled: true });

  const method = request.method;
  const options = Array.isArray(request.options) ? request.options : [];
  const title = typeof request.title === "string" ? request.title : "";

  return (
    <div className="dialog-backdrop" onClick={cancel}>
      <div className="dialog" onClick={(e) => e.stopPropagation()} role="dialog">
        {title && <h3 className="dialog-title">{title}</h3>}
        {typeof request.message === "string" && request.message && (
          <p className="dialog-message">{request.message}</p>
        )}

        {method === "confirm" && (
          <div className="dialog-actions">
            <button type="button" className="btn" onClick={cancel}>
              ยกเลิก
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => onRespond(request.id, { confirmed: true })}
            >
              ตกลง
            </button>
          </div>
        )}

        {method === "select" && (
          <div className="dialog-options">
            {options.map((option) => (
              <button
                type="button"
                key={option}
                className="dialog-option"
                onClick={() => onRespond(request.id, { value: option })}
              >
                {option}
              </button>
            ))}
            <button type="button" className="btn btn-ghost btn-xs" onClick={cancel}>
              ยกเลิก
            </button>
          </div>
        )}

        {(method === "input" || method === "editor") && (
          <>
            {method === "editor" ? (
              <textarea
                className="dialog-editor"
                value={text}
                onChange={(e) => setText(e.target.value)}
                placeholder={typeof request.placeholder === "string" ? request.placeholder : ""}
                autoFocus
              />
            ) : (
              <input
                className="dialog-input"
                value={text}
                onChange={(e) => setText(e.target.value)}
                placeholder={typeof request.placeholder === "string" ? request.placeholder : ""}
                autoFocus
                onKeyDown={(e) => {
                  if (e.key === "Enter") onRespond(request.id, { value: text });
                }}
              />
            )}
            <div className="dialog-actions">
              <button type="button" className="btn" onClick={cancel}>
                ยกเลิก
              </button>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => onRespond(request.id, { value: text })}
              >
                ตกลง
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
