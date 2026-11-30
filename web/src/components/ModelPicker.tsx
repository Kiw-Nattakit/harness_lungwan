/**
 * ModelPicker — choose which model a chat runs on.
 *
 * The list is exactly "the models the configured APIs actually offer": it comes
 * from the provider store, which is what the harness published to the container
 * as models.json. The current selection is read back from pi's own state so the
 * UI cannot drift from reality.
 */

import { useEffect, useMemo, useRef, useState } from "react";

import type { ChatModelOption } from "../lib/chat";

type Props = {
  models: ChatModelOption[];
  /** pi's current model, as `{ provider, id, name }`. */
  current: { provider?: string; id?: string; name?: string } | null | undefined;
  disabled?: boolean;
  onSelect: (provider: string, modelId: string) => void;
  onOpenSettings?: () => void;
};

export function ModelPicker({ models, current, disabled, onSelect, onOpenSettings }: Props) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const rootRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    inputRef.current?.focus();
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  const currentKey = current?.provider && current?.id ? `${current.provider}/${current.id}` : null;
  const currentLabel =
    models.find((m) => `${m.provider}/${m.modelId}` === currentKey)?.name ??
    current?.name ??
    current?.id ??
    "ไม่มี model";

  const grouped = useMemo(() => {
    const q = query.trim().toLowerCase();
    const filtered = q
      ? models.filter(
          (m) =>
            m.modelId.toLowerCase().includes(q) ||
            m.name.toLowerCase().includes(q) ||
            m.providerLabel.toLowerCase().includes(q),
        )
      : models;
    const map = new Map<string, ChatModelOption[]>();
    for (const model of filtered) {
      const list = map.get(model.providerLabel) ?? [];
      list.push(model);
      map.set(model.providerLabel, list);
    }
    return [...map.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }, [models, query]);

  if (models.length === 0) {
    return (
      <button type="button" className="meta-pill mp-empty" onClick={onOpenSettings}>
        ยังไม่ได้ตั้งค่า AI
      </button>
    );
  }

  return (
    <div className="mp" ref={rootRef}>
      <button
        type="button"
        className="mp-trigger"
        onClick={() => setOpen((v) => !v)}
        disabled={disabled}
        title="เลือก model"
      >
        <span className="mp-current">{currentLabel}</span>
        <span className="mp-caret" aria-hidden>
          ▾
        </span>
      </button>

      {open && (
        <div className="mp-panel" role="listbox">
          <div className="mp-search">
            <input
              ref={inputRef}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="ค้นหา model หรือเจ้า…"
              onKeyDown={(e) => {
                if (e.key === "Escape") setOpen(false);
              }}
            />
          </div>
          <div className="mp-list">
            {grouped.length === 0 && <div className="mp-none">ไม่พบ model ที่ค้นหา</div>}
            {grouped.map(([label, items]) => (
              <div className="mp-group" key={label}>
                <div className="mp-group-head">{label}</div>
                {items.map((item) => {
                  const key = `${item.provider}/${item.modelId}`;
                  const active = key === currentKey;
                  return (
                    <button
                      type="button"
                      key={key}
                      className={`mp-item${active ? " mp-item-on" : ""}`}
                      onClick={() => {
                        setOpen(false);
                        setQuery("");
                        if (!active) onSelect(item.provider, item.modelId);
                      }}
                      role="option"
                      aria-selected={active}
                    >
                      <span className="mp-item-name">{item.name}</span>
                      <span className="mp-item-meta">
                        {item.contextWindow ? `${Math.round(item.contextWindow / 1000)}k` : item.modelId}
                      </span>
                    </button>
                  );
                })}
              </div>
            ))}
          </div>
          {onOpenSettings && (
            <button
              type="button"
              className="mp-foot"
              onClick={() => {
                setOpen(false);
                onOpenSettings();
              }}
            >
              ตั้งค่า AI Providers…
            </button>
          )}
        </div>
      )}
    </div>
  );
}
