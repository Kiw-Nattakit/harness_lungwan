/**
 * Target allowlist — SECURITY G1.
 *
 * The ONLY source of container identity is TARGET_CONTAINERS. A name arriving
 * in a request is compared against this list BEFORE any Docker API call is
 * made. Never pass a request-derived string straight into dockerode.
 */

export class HttpError extends Error {
  status: number;
  code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "HttpError";
    this.status = status;
    this.code = code;
  }
}

/** Parse `" a , b ,, c "` → `["a","b","c"]`, preserving order, dropping empties. */
export function parseAllowlist(raw: string | undefined | null): string[] {
  if (!raw) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(",")) {
    const name = part.trim();
    if (!name || seen.has(name)) continue;
    seen.add(name);
    out.push(name);
  }
  return out;
}

/**
 * Resolve a request-supplied target name against the allowlist.
 *
 * Matching is exact and case-sensitive: `ai-sandbox` and `AI-Sandbox` are
 * different Docker container names, so accepting either would be a footgun.
 *
 * @throws HttpError 403 when the name is not allowlisted (nothing is called).
 * @throws HttpError 400 when the name is empty.
 */
export function resolveTarget(rawFromRequest: string | undefined, allowlist: string[]): string {
  const name = (rawFromRequest ?? "").trim();
  if (!name) {
    throw new HttpError(400, "BAD_TARGET", "target is required");
  }
  if (!allowlist.includes(name)) {
    throw new HttpError(403, "TARGET_NOT_ALLOWED", `target '${name}' is not in TARGET_CONTAINERS`);
  }
  return name;
}
