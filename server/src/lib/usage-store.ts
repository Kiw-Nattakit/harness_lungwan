/**
 * Usage log — append-only JSONL on the /data volume (docs/USAGE.md).
 *
 * One line per proxied model call, written after the response finishes. Only
 * counters and identifiers are stored: no prompt, no completion, no key. The
 * file is the source of truth for the report; if it is not writable the proxy
 * still serves chat normally and the failure is reported once.
 *
 * Retention: `USAGE_RETENTION_DAYS` (default 180) and `USAGE_MAX_BYTES`
 * (default 50 MB). Pruning rewrites the file atomically.
 */

import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname } from "node:path";

import type { UsageEntry } from "./usage.ts";

export function usageFile(): string {
  return process.env.USAGE_FILE ?? "/data/usage.jsonl";
}

export function retentionDays(): number {
  const raw = Number(process.env.USAGE_RETENTION_DAYS ?? "180");
  return Number.isFinite(raw) && raw >= 1 ? Math.min(3650, Math.trunc(raw)) : 180;
}

export function maxBytes(): number {
  const raw = Number(process.env.USAGE_MAX_BYTES ?? String(50 * 1024 * 1024));
  return Number.isFinite(raw) && raw >= 4096 ? Math.trunc(raw) : 50 * 1024 * 1024;
}

const warned = new Set<string>();
function warnOnce(message: string): void {
  if (warned.has(message)) return;
  warned.add(message);
  console.warn(`[usage] ${message}`);
}

export type UsageStorageStatus = {
  path: string;
  writable: boolean;
  error: string | null;
  bytes: number;
};

export function usageStorageStatus(): UsageStorageStatus {
  const path = usageFile();
  let bytes = 0;
  try {
    mkdirSync(dirname(path), { recursive: true });
    const probe = `${path}.probe`;
    writeFileSync(probe, "");
    rmSync(probe, { force: true });
    bytes = existsSync(path) ? statSync(path).size : 0;
    return { path, writable: true, error: null, bytes };
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    const hint =
      code === "EACCES" || code === "EPERM"
        ? "the directory is not owned by this user"
        : code === "EROFS"
          ? "the filesystem is read-only — mount a writable volume at /data"
          : (err as Error).message;
    return { path, writable: false, error: hint, bytes };
  }
}

/**
 * Append one entry. Synchronous on purpose: the payload is ~200 bytes and a
 * queue would only delay the write without making it more reliable.
 */
export function appendUsage(entry: UsageEntry): void {
  const path = usageFile();
  try {
    mkdirSync(dirname(path), { recursive: true });
    appendFileSync(path, `${JSON.stringify(entry)}\n`);
  } catch (err) {
    warnOnce(
      `cannot append to ${path}: ${(err as Error).message} — usage for this call is not recorded`,
    );
  }
}

/** Parse one line; malformed or foreign lines are skipped, never fatal. */
export function parseUsageLine(line: string): UsageEntry | null {
  const text = line.trim();
  if (!text) return null;
  try {
    const raw = JSON.parse(text) as Partial<UsageEntry>;
    if (typeof raw.ts !== "string" || typeof raw.day !== "string") return null;
    const n = (value: unknown) => (Number.isFinite(Number(value)) ? Number(value) : 0);
    return {
      ts: raw.ts,
      day: raw.day,
      target: typeof raw.target === "string" ? raw.target : "",
      provider: typeof raw.provider === "string" ? raw.provider : "",
      model: typeof raw.model === "string" ? raw.model : "",
      mode: raw.mode === "stream" || raw.mode === "json" ? raw.mode : "none",
      status: n(raw.status),
      durationMs: n(raw.durationMs),
      input: n(raw.input),
      output: n(raw.output),
      cacheRead: n(raw.cacheRead),
      cacheWrite: n(raw.cacheWrite),
      reasoning: n(raw.reasoning),
      usd: raw.usd === null || raw.usd === undefined ? null : n(raw.usd),
      pricing:
        raw.pricing === "manual" || raw.pricing === "catalogue" ? raw.pricing : null,
      usageKnown: raw.usageKnown !== false,
    };
  } catch {
    return null;
  }
}

export function readUsage(): { entries: UsageEntry[]; malformed: number } {
  const path = usageFile();
  if (!existsSync(path)) return { entries: [], malformed: 0 };

  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (err) {
    warnOnce(`cannot read ${path}: ${(err as Error).message}`);
    return { entries: [], malformed: 0 };
  }

  const entries: UsageEntry[] = [];
  let malformed = 0;
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    const entry = parseUsageLine(line);
    if (entry) entries.push(entry);
    else malformed += 1;
  }
  return { entries, malformed };
}

/**
 * Drop entries older than the retention window, then the oldest lines until the
 * file fits the size cap. Returns what happened so the caller can log it.
 */
export function pruneUsage(now = new Date()): { kept: number; dropped: number; bytes: number } {
  const path = usageFile();
  if (!existsSync(path)) return { kept: 0, dropped: 0, bytes: 0 };

  const { entries, malformed } = readUsage();
  const cutoff = now.getTime() - retentionDays() * 24 * 60 * 60 * 1000;
  const kept = entries.filter((entry) => {
    const ts = Date.parse(entry.ts);
    return Number.isFinite(ts) && ts >= cutoff;
  });

  // Size cap: keep the newest entries that fit. Entries are appended in order,
  // so the tail is the newest.
  const cap = maxBytes();
  let bytes = kept.reduce((sum, entry) => sum + JSON.stringify(entry).length + 1, 0);
  let start = 0;
  while (bytes > cap && start < kept.length) {
    bytes -= JSON.stringify(kept[start]!).length + 1;
    start += 1;
  }
  const final = kept.slice(start);
  const dropped = entries.length - final.length + malformed;
  if (dropped === 0) return { kept: entries.length, dropped: 0, bytes: statSync(path).size };

  try {
    mkdirSync(dirname(path), { recursive: true });
    const tmp = `${path}.tmp`;
    writeFileSync(tmp, final.map((entry) => `${JSON.stringify(entry)}\n`).join(""), {
      mode: 0o600,
    });
    renameSync(tmp, path);
  } catch (err) {
    warnOnce(`cannot prune ${path}: ${(err as Error).message}`);
    return { kept: entries.length, dropped: 0, bytes: 0 };
  }
  return { kept: final.length, dropped, bytes };
}
