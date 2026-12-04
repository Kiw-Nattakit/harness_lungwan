/**
 * harness-knowledge-guard — a pi extension that makes "read this first" real.
 *
 * The harness marks some knowledge documents as *required*: their skill file
 * must be read before the agent is allowed to change anything. This extension
 * enforces that, because a system-prompt instruction alone is only a request.
 *
 * Installed into `<agentDir>/extensions/` next to the git guard. Its companion
 * manifest `<agentDir>/harness-knowledge-guard.json` is rewritten on every
 * knowledge sync, so the requirement always matches the documents the operator
 * enabled.
 *
 * Behaviour:
 *   read of a required file  → requirement satisfied for this session
 *   bash/write/edit/...      → blocked until every required file is read
 *   compaction               → requirement re-armed (context was rewritten)
 *
 * Plain JavaScript with node built-ins only, so it loads wherever pi lives
 * inside the target container. Set `HARNESS_KNOWLEDGE_GUARD=0` to disable.
 */

import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";

/** `<agentDir>/extensions/harness-knowledge-guard.js` → `<agentDir>/…json` */
const MANIFEST_URL = new URL("../harness-knowledge-guard.json", import.meta.url);

/**
 * Manifest location. Defaults to the file the harness writes next to the
 * extension; `HARNESS_KNOWLEDGE_GUARD_FILE` exists for a non-standard agent dir
 * and for the harness's own tests.
 */
function manifestUrl() {
  const override = process.env.HARNESS_KNOWLEDGE_GUARD_FILE;
  if (typeof override === "string" && override.startsWith("/")) {
    return pathToFileURL(override);
  }
  return MANIFEST_URL;
}

/** Avoid flooding stderr when a model keeps retrying the same blocked call. */
const MAX_BLOCKED_REPORTS = 3;

function isObject(value) {
  return Boolean(value) && typeof value === "object";
}

/** Read the manifest written by the harness. Any failure means "no requirement". */
export function loadManifest(url = MANIFEST_URL) {
  try {
    const path = fileURLToPath(url);
    if (!existsSync(path)) return { files: [], blockTools: [] };
    const parsed = JSON.parse(readFileSync(path, "utf8"));
    const files = Array.isArray(parsed.files)
      ? parsed.files.filter(
          (entry) =>
            isObject(entry) &&
            typeof entry.path === "string" &&
            entry.path.startsWith("/") &&
            existsSync(entry.path),
        )
      : [];
    const blockTools = Array.isArray(parsed.blockTools)
      ? parsed.blockTools.filter((name) => typeof name === "string")
      : ["bash", "write", "edit"];
    return { files, blockTools };
  } catch {
    return { files: [], blockTools: [] };
  }
}

/** Absolute, normalised path for comparing a tool argument with a manifest path. */
export function normalizePath(raw, cwd = "/") {
  if (typeof raw !== "string") return "";
  const trimmed = raw.replace(/^@/, "").trim();
  if (!trimmed) return "";
  const absolute = trimmed.startsWith("/") ? trimmed : `${cwd.replace(/\/+$/, "")}/${trimmed}`;
  const parts = [];
  for (const segment of absolute.split("/")) {
    if (!segment || segment === ".") continue;
    if (segment === "..") {
      parts.pop();
      continue;
    }
    parts.push(segment);
  }
  return `/${parts.join("/")}`;
}

/** Required entries that have not been read yet. */
export function pendingReads(required, read) {
  const seen = read instanceof Set ? read : new Set(read ?? []);
  return (Array.isArray(required) ? required : []).filter(
    (entry) => isObject(entry) && typeof entry.path === "string" && !seen.has(entry.path),
  );
}

export function shouldBlock(toolName, blockTools, pending) {
  if (!Array.isArray(pending) || pending.length === 0) return false;
  return (Array.isArray(blockTools) ? blockTools : []).includes(toolName);
}

/**
 * A `read` result satisfies a requirement. `cat <file>` through bash counts too:
 * the point is that the text reached the model, not which tool fetched it.
 */
export function pathsToMarkRead(event, required, workspace = "/") {
  const input = isObject(event?.input) ? event.input : {};
  // Tool paths are relative to pi's working directory, not to the agent dir.
  const cwd = typeof input.cwd === "string" ? input.cwd : workspace;
  const candidates = [];
  if (typeof input.path === "string") candidates.push(input.path);
  if (typeof input.command === "string") {
    for (const entry of Array.isArray(required) ? required : []) {
      if (isObject(entry) && typeof entry.path === "string" && input.command.includes(entry.path)) {
        candidates.push(entry.path);
      }
    }
  }
  return candidates
    .map((value) => normalizePath(value, cwd))
    .filter((value) => value.length > 0);
}

/** Instruction injected before the run, and used as the block reason. */
export function requirementMessage(pending) {
  const list = (Array.isArray(pending) ? pending : [])
    .map((entry) => `- ${entry.title}: ${entry.path}`)
    .join("\n");
  return (
    "KNOWLEDGE REQUIRED — the operator requires these documents to be read " +
    "before anything is changed:\n" +
    `${list}\n\n` +
    "Read each file with the `read` tool now, then continue with the task. " +
    "Until they are read, mutating tools are blocked."
  );
}

export default function knowledgeGuard(pi) {
  if (process.env.HARNESS_KNOWLEDGE_GUARD === "0") return;

  let manifest = { files: [], blockTools: [] };
  const read = new Set();
  let reports = 0;

  const refresh = () => {
    manifest = loadManifest(manifestUrl());
    // A file that disappeared is not a requirement any more. Drop it so a stale
    // manifest can never brick a session.
    for (const path of read) {
      if (!manifest.files.some((entry) => entry.path === path)) read.delete(path);
    }
  };

  pi.on("session_start", async () => {
    refresh();
  });

  // After compaction the transcript was rewritten: re-arm the requirement.
  pi.on("session_before_compact", async () => {
    read.clear();
    refresh();
  });

  pi.on("tool_result", async (event, ctx) => {
    if (!isObject(event) || event.isError) return;
    if (event.toolName !== "read" && event.toolName !== "bash") return;
    for (const path of pathsToMarkRead(event, manifest.files, ctx?.cwd)) {
      read.add(path);
    }
  });

  pi.on("before_agent_start", async (event) => {
    const pending = pendingReads(manifest.files, read);
    if (pending.length === 0) return;
    // Only remind on real user turns; a custom (extension-triggered) run does
    // not ask the model to act on the workspace.
    if (event?.messageType !== "user") return;
    reports = 0;
    return {
      message: {
        customType: "knowledge-required",
        content: requirementMessage(pending),
        display: false,
      },
    };
  });

  pi.on("tool_call", async (event) => {
    const name = event?.toolName;
    const pending = pendingReads(manifest.files, read);
    if (!shouldBlock(name, manifest.blockTools, pending)) return;
    reports += 1;
    if (reports <= MAX_BLOCKED_REPORTS) {
      try {
        // stderr only: stdout carries the RPC protocol.
        console.error(
          `knowledge guard: blocked ${name} — ${pending.length} required document(s) unread`,
        );
      } catch {
        /* logging is best-effort */
      }
    }
    return { block: true, reason: requirementMessage(pending) };
  });
}

// Exported for the harness's own tests; harmless inside pi.
export { MAX_BLOCKED_REPORTS };
