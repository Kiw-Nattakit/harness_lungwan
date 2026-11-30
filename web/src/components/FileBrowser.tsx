/**
 * FileBrowser — pick a file or folder from the target container's workspace.
 *
 * Opened from the composer with `@`. Paths are relative to the container's
 * workspace; the server refuses anything containing `..`.
 */

import { useCallback, useEffect, useState } from "react";

import { listFiles, type Entry, type Listing } from "../lib/files";

type Props = {
  target: string;
  /** "file" inserts a mention; "dir" is the same but hints at a directory. */
  mode?: "file" | "any";
  onPick: (path: string, entry: Entry) => void;
  onClose: () => void;
};

export function FileBrowser({ target, mode = "any", onPick, onClose }: Props) {
  const [path, setPath] = useState("");
  const [listing, setListing] = useState<Listing | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(
    async (next: string) => {
      setLoading(true);
      setError(null);
      try {
        setListing(await listFiles(target, next));
        setPath(next);
      } catch (err) {
        setError((err as Error).message);
      } finally {
        setLoading(false);
      }
    },
    [target],
  );

  useEffect(() => {
    void load("");
  }, [load]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  const segments = path ? path.split("/") : [];

  return (
    <div className="fb-backdrop" onClick={onClose}>
      <div className="fb" onClick={(e) => e.stopPropagation()}>
        <header className="fb-head">
          <div className="fb-crumbs">
            <button type="button" className="fb-crumb" onClick={() => void load("")}>
              {target}
            </button>
            {segments.map((segment, index) => {
              const target_ = segments.slice(0, index + 1).join("/");
              return (
                <span key={target_} className="fb-crumb-wrap">
                  <span className="fb-sep">/</span>
                  <button type="button" className="fb-crumb" onClick={() => void load(target_)}>
                    {segment}
                  </button>
                </span>
              );
            })}
          </div>
          <button type="button" className="btn btn-icon" onClick={onClose} title="ปิด">
            ✕
          </button>
        </header>

        {path && (
          <button type="button" className="fb-row fb-up" onClick={() => void load(listing?.parent ?? "")}>
            <span className="fb-icon">↰</span>
            <span className="fb-name">..</span>
          </button>
        )}

        <div className="fb-list">
          {loading && <div className="fb-empty">กำลังโหลด…</div>}
          {error && <div className="fb-empty fb-error">{error}</div>}
          {!loading && !error && listing && listing.entries.length === 0 && (
            <div className="fb-empty">โฟลเดอร์ว่าง</div>
          )}
          {listing?.entries.map((entry) => {
            const next = path ? `${path}/${entry.name}` : entry.name;
            return (
              <div className="fb-row" key={entry.name}>
                <button
                  type="button"
                  className="fb-open"
                  onClick={() => {
                    if (entry.type === "dir") void load(next);
                    else onPick(next, entry);
                  }}
                  title={entry.type === "dir" ? "เปิดโฟลเดอร์" : "แนบไฟล์นี้"}
                >
                  <span className="fb-icon">{entry.type === "dir" ? "📁" : "📄"}</span>
                  <span className="fb-name">{entry.name}</span>
                </button>
                {entry.type === "dir" && mode === "any" && (
                  <button
                    type="button"
                    className="fb-pick"
                    onClick={() => onPick(next, entry)}
                    title="แนบทั้งโฟลเดอร์"
                  >
                    เลือก
                  </button>
                )}
              </div>
            );
          })}
        </div>

        <footer className="fb-foot">
          คลิกไฟล์เพื่อแนบ · `..` เพื่อย้อนกลับ · Esc เพื่อปิด
        </footer>
      </div>
    </div>
  );
}
