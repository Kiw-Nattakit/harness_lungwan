/**
 * Policy store — the operator's standing rules, injected into the system prompt
 * of the **running** agent on every turn (docs/POLICY.md).
 *
 * Difference from Knowledge (`always` documents): those are baked into
 * `APPEND_SYSTEM.md` and only read when pi starts, so editing them restarts the
 * chat process. Policy is read by a small extension on every run, so an edit
 * applies to the next message without losing the session.
 *
 * Storage is one JSON file, 0600, on the /data volume. No secrets, so the full
 * text is returned to the browser.
 */

import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export type PolicyRule = {
  /** Slug; also the markdown sub-heading anchor. */
  id: string;
  title: string;
  /** Markdown body. Kept small — this text is in every request. */
  content: string;
  enabled: boolean;
  updatedAt: string;
};

export type PolicyStore = { version: 1; rules: PolicyRule[] };

export class PolicyError extends Error {
  code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "PolicyError";
    this.code = code;
  }
}

const ID_RE = /^[a-z0-9][a-z0-9-]{0,47}$/;
export const MAX_RULES = 32;
export const MAX_TITLE = 120;
/** Deliberately tight: policy text is paid for on every single request. */
export const MAX_CONTENT = 20_000;

export function policyFile(): string {
  return process.env.POLICY_FILE ?? "/data/policy.json";
}

// ── Read / write ───────────────────────────────────────────────────────

let cache: { mtimeMs: number; store: PolicyStore } | null = null;
const warned = new Set<string>();
function warnOnce(message: string): void {
  if (warned.has(message)) return;
  warned.add(message);
  console.warn(`[policy] ${message}`);
}

export function readStore(): PolicyStore {
  const file = policyFile();
  try {
    const stat = statSync(file);
    if (cache && cache.mtimeMs === stat.mtimeMs) return cache.store;
    const parsed = JSON.parse(readFileSync(file, "utf8")) as Partial<PolicyStore>;
    const rules = Array.isArray(parsed.rules)
      ? parsed.rules
          .filter((rule): rule is PolicyRule => Boolean(rule) && typeof rule === "object")
          .slice(0, MAX_RULES)
          .map((rule) => ({
            id: typeof rule.id === "string" ? rule.id : "",
            title: typeof rule.title === "string" ? rule.title : "",
            content: typeof rule.content === "string" ? rule.content : "",
            enabled: rule.enabled !== false,
            updatedAt: typeof rule.updatedAt === "string" ? rule.updatedAt : new Date(0).toISOString(),
          }))
          // A hand-edited file can contain anything; ids become markdown, not
          // paths, but keeping them slug-only keeps the file trustworthy.
          .filter((rule) => ID_RE.test(rule.id))
      : [];
    const store: PolicyStore = { version: 1, rules };
    cache = { mtimeMs: stat.mtimeMs, store };
    return store;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== "ENOENT") warnOnce(`cannot read ${file}: ${(err as Error).message}`);
    return cache?.store ?? { version: 1, rules: [] };
  }
}

export function writeStore(store: PolicyStore): void {
  const file = policyFile();
  try {
    mkdirSync(dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(store, null, 2)}\n`, { mode: 0o600 });
    renameSync(tmp, file);
    cache = { mtimeMs: statSync(file).mtimeMs, store };
  } catch (err) {
    warnOnce(
      `CANNOT PERSIST policy to ${file}: ${(err as Error).message} — ` +
        "rules are in memory until restart",
    );
    cache = { mtimeMs: 0, store };
  }
}

export type PolicyStorageStatus = { path: string; writable: boolean; error: string | null };

export function policyStorageStatus(): PolicyStorageStatus {
  const path = policyFile();
  try {
    mkdirSync(dirname(path), { recursive: true });
    const probe = `${path}.probe`;
    writeFileSync(probe, "");
    rmSync(probe, { force: true });
    return { path, writable: true, error: null };
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    const hint =
      code === "EACCES" || code === "EPERM"
        ? "the directory is not owned by this user — a root-owned volume is the usual cause"
        : code === "EROFS"
          ? "the filesystem is read-only — mount a writable volume at /data"
          : (err as Error).message;
    return { path, writable: false, error: hint };
  }
}

// ── Validation ─────────────────────────────────────────────────────────

export function slugify(raw: string): string {
  const slug = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
    .replace(/-+$/g, "");
  return slug || "rule";
}

export function validatePolicyInput(raw: unknown, existingIds: string[] = []): PolicyRule {
  if (!raw || typeof raw !== "object") {
    throw new PolicyError("BAD_POLICY", "rule must be an object");
  }
  const input = raw as Record<string, unknown>;

  const title = typeof input.title === "string" ? input.title.trim() : "";
  if (!title) throw new PolicyError("BAD_POLICY", "title is required");
  if (title.length > MAX_TITLE) throw new PolicyError("BAD_POLICY", "title is too long");
  if (/[\r\n]/.test(title)) throw new PolicyError("BAD_POLICY", "title must be a single line");

  const content = typeof input.content === "string" ? input.content : "";
  if (!content.trim()) throw new PolicyError("BAD_POLICY", "content is required");
  if (content.length > MAX_CONTENT) {
    throw new PolicyError("BAD_POLICY", `content must be at most ${MAX_CONTENT} characters`);
  }

  let id = typeof input.id === "string" ? input.id.trim().toLowerCase() : "";
  if (!id) {
    const base = slugify(title);
    id = base;
    for (let n = 2; existingIds.includes(id) && n < 1000; n += 1) id = `${base}-${n}`;
  }
  if (!ID_RE.test(id)) {
    throw new PolicyError("BAD_POLICY_ID", "id must match ^[a-z0-9][a-z0-9-]{0,47}$");
  }

  return {
    id,
    title,
    content,
    enabled: input.enabled === undefined ? true : Boolean(input.enabled),
    updatedAt: new Date().toISOString(),
  };
}

// ── CRUD ───────────────────────────────────────────────────────────────

export function listPolicy(): PolicyRule[] {
  return readStore().rules;
}

export function getPolicy(id: string): PolicyRule | undefined {
  return readStore().rules.find((rule) => rule.id === id);
}

export function upsertPolicy(rule: PolicyRule): PolicyStore {
  const store = readStore();
  const index = store.rules.findIndex((entry) => entry.id === rule.id);
  if (index < 0 && store.rules.length >= MAX_RULES) {
    throw new PolicyError("TOO_MANY_RULES", `at most ${MAX_RULES} rules`);
  }
  const rules = [...store.rules];
  if (index >= 0) rules[index] = rule;
  else rules.push(rule);
  const updated: PolicyStore = { version: 1, rules };
  writeStore(updated);
  return updated;
}

export function removePolicy(id: string): PolicyStore {
  const store = readStore();
  const updated: PolicyStore = { version: 1, rules: store.rules.filter((rule) => rule.id !== id) };
  writeStore(updated);
  return updated;
}

/** True when at least one enabled rule will be injected into the prompt. */
export function hasActivePolicy(): boolean {
  return listPolicy().some((rule) => rule.enabled && rule.content.trim().length > 0);
}

/**
 * The content of `<agentDir>/harness-policy.md`, or "" when nothing is enabled.
 * Reading it on every turn is what makes an edit take effect immediately.
 */
export function renderPolicy(rules: PolicyRule[]): string {
  const active = rules.filter((rule) => rule.enabled && rule.content.trim());
  if (active.length === 0) return "";
  const parts = [
    "# Operator policy",
    "",
    "These rules come from the operator and take precedence over your defaults.",
    "Follow them in every reply and every tool call in this session. If a rule",
    "makes the request impossible, say so explicitly instead of ignoring it.",
    "",
  ];
  for (const rule of active) {
    parts.push(`## ${rule.title}`, "", rule.content.replace(/\s+$/, ""), "");
  }
  return `${parts.join("\n")}\n`;
}
