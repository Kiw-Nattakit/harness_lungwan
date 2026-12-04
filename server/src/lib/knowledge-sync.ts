/**
 * Publish the knowledge base into each target container.
 *
 * Two pi-native targets, both under the container's agent directory:
 *
 *   skills/kb-<id>/SKILL.md   on-demand knowledge (pi advertises name+description)
 *   APPEND_SYSTEM.md          always-on knowledge (merged managed block)
 *
 * The target's own skills and its own APPEND_SYSTEM.md are preserved: only the
 * `kb-*` directories listed in our manifest are ever deleted, and only the
 * marked region of APPEND_SYSTEM.md is rewritten (docs/KNOWLEDGE.md).
 */

import { readFileSync } from "node:fs";

import { execCapture, execWriteFile } from "./docker.ts";
import { resolveAgentDir } from "./agent-dir.ts";
import {
  isManagedSkillDir,
  listKnowledge,
  mergeManagedBlock,
  parseManifest,
  planKnowledgeFiles,
} from "./knowledge.ts";

/** Our bookkeeping file, next to models.json. Lists the skill dirs we own. */
const MANIFEST = ".harness-knowledge.json";
/** pi appends this file to its system prompt on every start. */
const APPEND_SYSTEM = "APPEND_SYSTEM.md";
/** Requirement manifest read by the guard extension (no request data in it). */
const GUARD_MANIFEST = "harness-knowledge-guard.json";
/** Ships the read-before-acting guard; auto-discovered from extensions/. */
const GUARD_ASSET = new URL("../../assets/harness-knowledge-guard.js", import.meta.url);
const GUARD_FILENAME = "harness-knowledge-guard.js";
/** Mutating tools the guard blocks while a required document is unread. */
const GUARD_BLOCK_TOOLS = ["bash", "write", "edit", "powershell"];

export type KnowledgeSyncResult = {
  target: string;
  /** Agent directory inside the container, or null when it could not resolve. */
  path: string | null;
  skillCount: number;
  alwaysCount: number;
  /** Documents the guard will require to be read before a mutating tool runs. */
  requiredCount: number;
  error: string | null;
};

export async function syncKnowledgeToTarget(target: string): Promise<KnowledgeSyncResult> {
  const docs = listKnowledge();
  const plan = planKnowledgeFiles(docs);
  const result: KnowledgeSyncResult = {
    target,
    path: null,
    skillCount: plan.files.length,
    alwaysCount: docs.filter((d) => d.enabled && d.content.trim() && d.apply === "always").length,
    requiredCount: plan.required.length,
    error: null,
  };

  try {
    const agentDir = await resolveAgentDir(target);
    result.path = agentDir;
    const manifestPath = `${agentDir}/${MANIFEST}`;

    // What did we write last time? Missing manifest is normal on a first sync.
    let previous = { version: 1 as const, skillDirs: [] as string[] };
    try {
      previous = parseManifest(await execCapture(target, ["cat", manifestPath]));
    } catch {
      previous = { version: 1, skillDirs: [] };
    }

    // Remove skills this document set no longer produces. Never touch a path we
    // did not write ourselves.
    for (const dir of previous.skillDirs) {
      if (plan.skillDirs.includes(dir) || !isManagedSkillDir(dir)) continue;
      await execCapture(target, ["rm", "-rf", "--", `${agentDir}/${dir}`]);
    }

    for (const file of plan.files) {
      const abs = `${agentDir}/${file.path}`;
      const dir = abs.slice(0, abs.lastIndexOf("/"));
      await execCapture(target, ["mkdir", "-p", dir]);
      await execWriteFile(target, abs, file.content);
    }

    // APPEND_SYSTEM.md is shared with the operator, so it is merged, not written.
    const appendPath = `${agentDir}/${APPEND_SYSTEM}`;
    let existing = "";
    try {
      existing = await execCapture(target, ["cat", appendPath]);
    } catch {
      existing = "";
    }
    const merged = mergeManagedBlock(existing, plan.alwaysBlock);
    if (merged !== existing) {
      await execWriteFile(target, appendPath, merged);
    }

    await execWriteFile(
      target,
      manifestPath,
      `${JSON.stringify({ version: 1, skillDirs: plan.skillDirs }, null, 2)}\n`,
    );

    await installGuard(target, agentDir, plan.required);
  } catch (err) {
    result.error = err instanceof Error ? err.message : String(err);
  }

  return result;
}

export async function syncKnowledgeToAll(targets: string[]): Promise<KnowledgeSyncResult[]> {
  return Promise.all(targets.map((t) => syncKnowledgeToTarget(t)));
}

/**
 * Install the read-before-acting guard and its manifest.
 *
 * The manifest carries absolute paths inside *this* container, so it is written
 * per target. When the guard is disabled the file list is emptied, which makes a
 * previously installed guard stop blocking instead of lingering with stale
 * requirements. Failure is not fatal: knowledge still works, it is just not
 * enforced — so it is reported as part of the per-target sync result upstream.
 */
async function installGuard(
  target: string,
  agentDir: string,
  required: { id: string; title: string; path: string }[],
): Promise<void> {
  const enabled = process.env.KNOWLEDGE_GUARD !== "0";
  const files = enabled
    ? required.map((entry) => ({
        id: entry.id,
        title: entry.title,
        path: `${agentDir}/${entry.path}`,
      }))
    : [];

  await execWriteFile(
    target,
    `${agentDir}/${GUARD_MANIFEST}`,
    `${JSON.stringify({ version: 1, blockTools: GUARD_BLOCK_TOOLS, files }, null, 2)}\n`,
  );
  if (!enabled) return;

  const source = readFileSync(GUARD_ASSET, "utf8");
  const dir = `${agentDir}/extensions`;
  await execCapture(target, ["mkdir", "-p", dir]);
  await execWriteFile(target, `${dir}/${GUARD_FILENAME}`, source);
}
