/**
 * Knowledge base store.
 *
 * The operator writes documents here; the harness republishes them into every
 * target container through two *native* pi mechanisms (docs/KNOWLEDGE.md):
 *
 *   always      → a managed block inside `<agent-dir>/APPEND_SYSTEM.md`, so the
 *                 text is part of the system prompt of every chat.
 *   on-demand   → `<agent-dir>/skills/kb-<id>/SKILL.md`, so pi advertises the
 *                 name + description and the model reads the body only when the
 *                 task actually needs it.
 *
 * No credential is involved and nothing here is secret, so unlike the provider
 * store the full text is returned to the browser. The rendering helpers are pure
 * (no dockerode import) so they are unit-testable without a daemon.
 */

import {
  chmodSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname } from "node:path";

export type ApplyMode = "always" | "on-demand";

export type KnowledgeDoc = {
  /** Slug. Also the skill directory suffix (`kb-<id>`). */
  id: string;
  title: string;
  /** One line the model uses to decide whether to load the skill. */
  description: string;
  /** Markdown body. */
  content: string;
  tags: string[];
  apply: ApplyMode;
  enabled: boolean;
  /**
   * on-demand only: the knowledge guard blocks write/edit/bash until the agent
   * has read this skill file in the current session (docs/KNOWLEDGE.md).
   */
  requireRead: boolean;
  updatedAt: string;
};

export type KnowledgeStore = { version: 1; docs: KnowledgeDoc[] };

export class KnowledgeError extends Error {
  code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "KnowledgeError";
    this.code = code;
  }
}

const ID_RE = /^[a-z0-9][a-z0-9-]{0,47}$/;
const TAG_RE = /^[\p{L}\p{N}_.+#-]{1,32}$/u;

export const MAX_DOCS = 64;
export const MAX_CONTENT = 200_000;
export const MAX_TITLE = 120;
export const MAX_DESCRIPTION = 500;
/** Request cap for an uploaded text file (bytes, not characters). */
export const MAX_UPLOAD_BYTES = 4 * 1024 * 1024;

/** Markers that delimit the harness-owned region of APPEND_SYSTEM.md. */
export const ALWAYS_BEGIN = "<!-- harness-lungwan:knowledge:begin -->";
export const ALWAYS_END = "<!-- harness-lungwan:knowledge:end -->";

export function knowledgeFile(): string {
  return process.env.KNOWLEDGE_FILE ?? "/data/knowledge.json";
}

// ── Read / write ───────────────────────────────────────────────────────

let cache: { mtimeMs: number; store: KnowledgeStore } | null = null;
const warned = new Set<string>();

function warnOnce(message: string): void {
  if (warned.has(message)) return;
  warned.add(message);
  console.warn(`[knowledge] ${message}`);
}

export function readStore(): KnowledgeStore {
  const file = knowledgeFile();
  try {
    const stat = statSync(file);
    if (cache && cache.mtimeMs === stat.mtimeMs) return cache.store;
    const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
    const store = normalizeStore(parsed);
    cache = { mtimeMs: stat.mtimeMs, store };
    return store;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== "ENOENT") {
      warnOnce(`cannot read ${file}: ${(err as Error).message} — using in-memory knowledge`);
    }
    return cache?.store ?? { version: 1, docs: [] };
  }
}

export function writeStore(store: KnowledgeStore): void {
  const file = knowledgeFile();
  try {
    mkdirSync(dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(store, null, 2)}\n`, { mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, file);
    cache = { mtimeMs: statSync(file).mtimeMs, store };
  } catch (err) {
    warnOnce(
      `CANNOT PERSIST knowledge base to ${file}: ${(err as Error).message}\n` +
        "        → documents are IN MEMORY ONLY and will be LOST on restart.\n" +
        "        → mount a writable volume at /data (docs/KNOWLEDGE.md § Storage).",
    );
    cache = { mtimeMs: 0, store };
  }
}

function normalizeStore(raw: unknown): KnowledgeStore {
  const obj = (raw ?? {}) as Partial<KnowledgeStore>;
  const docs = Array.isArray(obj.docs)
    ? obj.docs.filter((d): d is KnowledgeDoc => Boolean(d) && typeof d === "object")
    : [];
  // The file is hand-editable, but its ids become directory names inside a
  // container. Anything that is not a plain slug is dropped, not "fixed".
  const safe: KnowledgeDoc[] = [];
  for (const doc of docs.slice(0, MAX_DOCS)) {
    const normalized = withDefaults(doc);
    if (!ID_RE.test(normalized.id)) {
      warnOnce(`ignoring document with invalid id '${normalized.id}'`);
      continue;
    }
    safe.push(normalized);
  }
  return { version: 1, docs: safe };
}

function withDefaults(doc: KnowledgeDoc): KnowledgeDoc {
  return {
    id: typeof doc.id === "string" ? doc.id : "",
    title: typeof doc.title === "string" ? doc.title : "",
    description: typeof doc.description === "string" ? doc.description : "",
    content: typeof doc.content === "string" ? doc.content : "",
    tags: Array.isArray(doc.tags) ? doc.tags.filter((t) => typeof t === "string") : [],
    apply: doc.apply === "always" ? "always" : "on-demand",
    enabled: doc.enabled !== false,
    requireRead: doc.requireRead === true && doc.apply !== "always",
    updatedAt: typeof doc.updatedAt === "string" ? doc.updatedAt : new Date(0).toISOString(),
  };
}

export type KnowledgeStorageStatus = { path: string; writable: boolean; error: string | null };

/** Same contract as the provider store's status: the UI warns when it is false. */
export function knowledgeStorageStatus(): KnowledgeStorageStatus {
  const path = knowledgeFile();
  try {
    mkdirSync(dirname(path), { recursive: true });
    const probe = `${path}.probe`;
    writeFileSync(probe, "", { mode: 0o600 });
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

const SINGLE_LINE = /\s+/g;

/** `"รายงาน รอบเดือน!"` → `"doc"`; ASCII titles keep a readable slug. */
export function slugify(raw: string): string {
  const slug = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
    .replace(/-+$/g, "");
  return slug || "doc";
}

/** Skill names are global in pi, so ours are namespaced and length-capped. */
export function skillName(doc: Pick<KnowledgeDoc, "id">): string {
  return `kb-${doc.id}`;
}

export function validateKnowledgeInput(raw: unknown, existingIds: string[] = []): KnowledgeDoc {
  if (!raw || typeof raw !== "object") {
    throw new KnowledgeError("BAD_KNOWLEDGE", "document must be an object");
  }
  const input = raw as Record<string, unknown>;

  const title = typeof input.title === "string" ? input.title.trim() : "";
  if (!title) throw new KnowledgeError("BAD_KNOWLEDGE", "title is required");
  if (title.length > MAX_TITLE) {
    throw new KnowledgeError("BAD_KNOWLEDGE", `title must be at most ${MAX_TITLE} characters`);
  }
  if (/[\r\n]/.test(title)) {
    throw new KnowledgeError("BAD_KNOWLEDGE", "title must be a single line");
  }

  const content = typeof input.content === "string" ? input.content : "";
  if (!content.trim()) throw new KnowledgeError("BAD_KNOWLEDGE", "content is required");
  if (content.length > MAX_CONTENT) {
    throw new KnowledgeError("BAD_KNOWLEDGE", `content is too large (max ${MAX_CONTENT} characters)`);
  }

  const requestedId = typeof input.id === "string" ? input.id.trim().toLowerCase() : "";
  const id = requestedId || uniqueId(slugify(title), existingIds);
  if (!ID_RE.test(id)) {
    throw new KnowledgeError(
      "BAD_KNOWLEDGE_ID",
      "id must match ^[a-z0-9][a-z0-9-]{0,47}$ (a-z, 0-9, hyphen)",
    );
  }

  const description = (typeof input.description === "string" ? input.description : "")
    .replace(SINGLE_LINE, " ")
    .trim();
  const finalDescription = (description || deriveDescription(title, content)).slice(
    0,
    MAX_DESCRIPTION,
  );

  const apply = parseApply(input.apply);
  const tags = dedupeTags(input.tags);

  return {
    id,
    title,
    description: finalDescription,
    content,
    tags,
    apply,
    enabled: input.enabled === undefined ? true : Boolean(input.enabled),
    // "read this before you act" only makes sense for a skill file; an always-on
    // document is already in the system prompt, so the flag is ignored there.
    requireRead: input.requireRead === true && apply === "on-demand",
    updatedAt: new Date().toISOString(),
  };
}

function parseApply(raw: unknown): ApplyMode {
  if (raw === undefined || raw === null || raw === "") return "on-demand";
  if (raw === "always" || raw === "on-demand") return raw;
  throw new KnowledgeError("BAD_KNOWLEDGE", "apply must be 'always' or 'on-demand'");
}

function dedupeTags(raw: unknown): string[] {
  if (raw === undefined || raw === null) return [];
  const list = Array.isArray(raw)
    ? raw
    : typeof raw === "string"
      ? // `tags: [a, b]` from a file frontmatter is a list in YAML terms
        raw
          .replace(/^\s*\[/, "")
          .replace(/\]\s*$/, "")
          .split(",")
      : (() => {
          throw new KnowledgeError("BAD_KNOWLEDGE", "tags must be an array or a comma list");
        })();
  const out: string[] = [];
  for (const entry of list) {
    if (typeof entry !== "string") continue;
    const tag = entry.trim();
    if (!tag) continue;
    if (!TAG_RE.test(tag)) {
      throw new KnowledgeError("BAD_KNOWLEDGE_TAG", `invalid tag '${tag}'`);
    }
    if (!out.includes(tag)) out.push(tag);
    if (out.length >= 8) break;
  }
  return out;
}

/** First readable line of the body — a usable routing hint when none is typed. */
export function deriveDescription(title: string, content: string): string {
  for (const line of content.split("\n")) {
    const text = line.trim();
    if (!text || text.startsWith("```") || text.startsWith("|")) continue;
    const cleaned = text
      .replace(/^#{1,6}\s*/, "")
      .replace(/^[-*+]\s+/, "")
      .replace(/^\d+[.)]\s+/, "")
      .trim();
    if (cleaned) return cleaned.length > 200 ? `${cleaned.slice(0, 199)}…` : cleaned;
  }
  return title;
}

function uniqueId(base: string, taken: string[]): string {
  if (!taken.includes(base)) return base;
  for (let n = 2; n < 1000; n += 1) {
    const candidate = `${base}-${n}`;
    if (!taken.includes(candidate)) return candidate;
  }
  return `${base}-${taken.length + 1}`;
}

// ── CRUD ───────────────────────────────────────────────────────────────

export function listKnowledge(): KnowledgeDoc[] {
  return [...readStore().docs].sort((a, b) =>
    a.title.localeCompare(b.title, undefined, { sensitivity: "base" }),
  );
}

export function getKnowledge(id: string): KnowledgeDoc | undefined {
  return readStore().docs.find((d) => d.id === id);
}

export function upsertKnowledge(doc: KnowledgeDoc): KnowledgeStore {
  const store = readStore();
  const index = store.docs.findIndex((d) => d.id === doc.id);
  if (index < 0 && store.docs.length >= MAX_DOCS) {
    throw new KnowledgeError("TOO_MANY_KNOWLEDGE", `at most ${MAX_DOCS} documents`);
  }
  const docs = [...store.docs];
  if (index >= 0) docs[index] = doc;
  else docs.push(doc);
  const updated: KnowledgeStore = { version: 1, docs };
  writeStore(updated);
  return updated;
}

export function removeKnowledge(id: string): KnowledgeStore {
  const store = readStore();
  const updated: KnowledgeStore = { version: 1, docs: store.docs.filter((d) => d.id !== id) };
  writeStore(updated);
  return updated;
}

// ── Importing an uploaded file ─────────────────────────────────────────

export type Frontmatter = { data: Record<string, string>; body: string };

/**
 * Minimal YAML frontmatter reader for uploaded files (`key: value` only).
 *
 * Deliberately small: it exists so a Markdown file can carry its own routing
 * description and apply mode, not to be a YAML implementation.
 */
export function parseFrontmatter(raw: string): Frontmatter {
  const text = raw.replace(/^\uFEFF/, "");
  if (!/^---\r?\n/.test(text)) return { data: {}, body: text };
  const lines = text.split(/\r?\n/);
  let end = -1;
  for (let i = 1; i < lines.length; i += 1) {
    if (lines[i]?.trim() === "---") {
      end = i;
      break;
    }
  }
  if (end < 0) return { data: {}, body: text };

  const data: Record<string, string> = {};
  for (const line of lines.slice(1, end)) {
    const match = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line.trim());
    if (!match) continue;
    data[match[1]!.toLowerCase()] = unquote(match[2]!.trim());
  }
  const body = lines
    .slice(end + 1)
    .join("\n")
    .replace(/^\s*\n/, "");
  return { data, body };
}

function unquote(value: string): string {
  const quoted = /^"(.*)"$/.exec(value) ?? /^'(.*)'$/.exec(value);
  if (!quoted) return value;
  return quoted[1]!.replace(/\\(.)/g, "$1");
}

/** Turn an uploaded text file into a validated document. */
export function docFromTextFile(
  filename: string,
  raw: string,
  existingIds: string[] = [],
  options: { replaceExisting?: boolean } = {},
): KnowledgeDoc {
  const { data, body } = parseFrontmatter(raw);
  const stem =
    (filename.split(/[\\/]/).pop() ?? "document").replace(/\.[^.]+$/, "").trim() || "document";
  const title = (data.title || stem).trim().slice(0, MAX_TITLE);
  const apply: ApplyMode = data.apply?.toLowerCase() === "always" ? "always" : "on-demand";

  // An explicit id in the frontmatter wins. Otherwise uploading the same file
  // again updates the document it created last time instead of piling up
  // `-2`, `-3` copies.
  const frontmatterId = (data.id ?? "").trim().toLowerCase();
  const stemId = slugify(stem);
  const id =
    (ID_RE.test(frontmatterId) && frontmatterId) ||
    (options.replaceExisting && existingIds.includes(stemId) ? stemId : "");

  return validateKnowledgeInput(
    {
      ...(id ? { id } : {}),
      title,
      description: data.description ?? "",
      content: body.trim(),
      tags: data.tags ?? "",
      apply,
      requireRead: /^(true|yes|1)$/i.test(data["require-read"] ?? ""),
      enabled: true,
    },
    existingIds,
  );
}

/** A NUL byte means this is not a text document, whatever its extension says. */
export function looksBinary(bytes: Uint8Array): boolean {
  const limit = Math.min(bytes.length, 8192);
  for (let i = 0; i < limit; i += 1) {
    if (bytes[i] === 0) return true;
  }
  return false;
}

// ── Rendering (pure — used by the container sync and by the tests) ─────

/** YAML-safe double-quoted scalar. Validation has already removed newlines. */
function yamlString(value: string): string {
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

export function renderSkill(doc: KnowledgeDoc): string {
  const body = doc.content.replace(/\s+$/, "");
  return [
    "---",
    `name: ${skillName(doc)}`,
    `description: ${yamlString(doc.description)}`,
    "---",
    "",
    `# ${doc.title}`,
    "",
    body,
    "",
    "<!-- Managed by Harness LungWan — edits are overwritten on the next save. -->",
    "",
  ].join("\n");
}

/**
 * The block that is merged into APPEND_SYSTEM.md.
 *
 * Returns an empty string when there is nothing to inject, which is also the
 * signal to *remove* a previously written block.
 */
export function renderAlwaysBlock(docs: KnowledgeDoc[]): string {
  const enabled = docs.filter((d) => d.enabled && d.apply === "always" && d.content.trim());
  if (enabled.length === 0) return "";
  const parts = [
    ALWAYS_BEGIN,
    "# Knowledge base (operator instructions)",
    "",
    "The sections below are standing instructions from the operator. Apply them in",
    "every task unless a specific request says otherwise. Prefer them over your own",
    "defaults; if one conflicts with the file you are editing, say so instead of",
    "silently ignoring it.",
    "",
  ];
  for (const doc of enabled) {
    parts.push(`## ${doc.title}`, "", doc.content.replace(/\s+$/, ""), "");
  }
  parts.push(ALWAYS_END);
  return `${parts.join("\n")}\n`;
}

/**
 * Insert, replace, or remove the managed region of an existing file, leaving
 * every other line untouched. A truncated region (begin without end) is treated
 * as extending to EOF, so a half-written file cannot duplicate the block.
 */
export function mergeManagedBlock(existing: string, block: string): string {
  const begin = existing.indexOf(ALWAYS_BEGIN);
  const end = begin >= 0 ? existing.indexOf(ALWAYS_END, begin) : -1;
  const regionEnd = begin < 0 ? -1 : end >= 0 ? end + ALWAYS_END.length : existing.length;

  if (begin < 0) return compose(existing, block, "");
  return compose(existing.slice(0, begin), block, existing.slice(regionEnd));
}

/**
 * Join the three regions with exactly one blank line at each boundary, so the
 * result does not depend on how the operator's file happened to be spaced.
 */
function compose(before: string, middle: string, after: string): string {
  const parts = [
    before.replace(/\s+$/, ""),
    middle.replace(/\s+$/, ""),
    after.replace(/^\s+/, "").replace(/\s+$/, ""),
  ].filter(Boolean);
  return parts.length > 0 ? `${parts.join("\n\n")}\n` : "";
}

/** Paths written inside the agent dir. All are derived from validated slugs. */
export type PlannedFile = { path: string; content: string };

export type KnowledgePlan = {
  files: PlannedFile[];
  skillDirs: string[];
  alwaysBlock: string;
  /** Skills the guard must see read before any mutating tool may run. */
  required: RequiredKnowledge[];
};

/** One entry of the guard manifest handed to the container extension. */
export type RequiredKnowledge = { id: string; title: string; path: string };

export function planKnowledgeFiles(docs: KnowledgeDoc[]): KnowledgePlan {
  const files: PlannedFile[] = [];
  const skillDirs: string[] = [];
  const required: RequiredKnowledge[] = [];
  const always: KnowledgeDoc[] = [];

  for (const doc of docs) {
    if (!doc.enabled || !doc.content.trim()) continue;
    if (doc.apply === "always") {
      always.push(doc);
      continue;
    }
    const dir = `skills/${skillName(doc)}`;
    const path = `${dir}/SKILL.md`;
    skillDirs.push(dir);
    files.push({ path, content: renderSkill(doc) });
    if (doc.requireRead) required.push({ id: doc.id, title: doc.title, path });
  }

  return {
    files,
    skillDirs,
    alwaysBlock: renderAlwaysBlock(always),
    required,
  };
}

/** Deletion is restricted to the namespace this module creates. */
export function isManagedSkillDir(path: string): boolean {
  return /^skills\/kb-[a-z0-9][a-z0-9-]*$/.test(path);
}

/** Manifest of what the harness owns inside one container's agent dir. */
export type KnowledgeManifest = { version: 1; skillDirs: string[] };

export function parseManifest(raw: string): KnowledgeManifest {
  try {
    const parsed = JSON.parse(raw) as Partial<KnowledgeManifest>;
    const dirs = Array.isArray(parsed.skillDirs)
      ? parsed.skillDirs.filter((d): d is string => typeof d === "string" && isManagedSkillDir(d))
      : [];
    return { version: 1, skillDirs: dirs };
  } catch {
    return { version: 1, skillDirs: [] };
  }
}
