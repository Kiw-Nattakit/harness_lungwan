/**
 * Pure path helpers for the workspace API. No dockerode import, so the rules
 * that keep a request from escaping the workspace are unit-testable directly.
 */

import { HttpError } from "./targets.ts";

/**
 * Normalise a client-supplied relative path.
 *
 * `..` segments are rejected outright rather than resolved: a browse API has no
 * legitimate use for them, and refusing them removes the whole class of escape
 * bugs.
 */
export function safeRelative(raw: string | undefined | null): string {
  const value = (raw ?? "").trim();
  if (!value || value === "." || value === "/") return "";
  if (value.startsWith("/")) {
    throw new HttpError(400, "BAD_PATH", "path must be relative to the workspace");
  }
  const parts = value.split("/").filter((p) => p !== "" && p !== ".");
  if (parts.includes("..")) {
    throw new HttpError(400, "BAD_PATH", "path must not contain '..'");
  }
  if (parts.some((p) => p.includes("\0"))) {
    throw new HttpError(400, "BAD_PATH", "invalid path");
  }
  return parts.join("/");
}

export function joinPath(root: string, rel: string): string {
  const base = root.replace(/\/+$/, "");
  if (!rel) return base || "/";
  return base ? `${base}/${rel}` : `/${rel}`;
}

/**
 * Strip anything that could confuse a path or an `@mention`.
 *
 * Whitespace becomes `_` on purpose: the staged path is pasted into the prompt
 * as `@path`, and a space would end the mention early. Unicode letters are kept
 * so non-Latin filenames survive (\p{M} covers Thai combining marks).
 */
export function sanitizeFilename(raw: string): string {
  const base = raw.split(/[\\/]/).pop() ?? "file";
  const cleaned = base
    .replace(/\s+/g, "_")
    .replace(/[^\p{L}\p{N}\p{M}._\-()+]/gu, "_")
    .replace(/^[.\s]+/, "")
    .slice(0, 120);
  return cleaned || "file";
}
