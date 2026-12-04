/**
 * Publish policy rules into each target container.
 *
 * Two files under the agent directory:
 *
 *   harness-policy.md                 the rules, re-read on every turn
 *   extensions/harness-policy.js      the extension that reads them
 *
 * An edit only rewrites the markdown, which is why the running chat picks it up
 * on its next message. The extension itself is part of start-up, so enabling
 * policy for the first time (or removing the last rule) needs one restart — the
 * route decides that by comparing `hasActivePolicy()` before and after.
 */

import { readFileSync } from "node:fs";

import { resolveAgentDir } from "./agent-dir.ts";
import { execCapture, execWriteFile } from "./docker.ts";
import { listPolicy, renderPolicy } from "./policy.ts";

const POLICY_FILENAME = "harness-policy.md";
const EXTENSION_FILENAME = "harness-policy.js";
const ASSET = new URL("../../assets/harness-policy.js", import.meta.url);

export type PolicySyncResult = {
  target: string;
  path: string | null;
  ruleCount: number;
  error: string | null;
};

export async function syncPolicyToTarget(target: string): Promise<PolicySyncResult> {
  const rules = listPolicy().filter((rule) => rule.enabled && rule.content.trim());
  const result: PolicySyncResult = { target, path: null, ruleCount: rules.length, error: null };

  try {
    const agentDir = await resolveAgentDir(target);
    result.path = agentDir;
    const policyPath = `${agentDir}/${POLICY_FILENAME}`;

    if (rules.length > 0) {
      await execWriteFile(target, policyPath, renderPolicy(rules));
    } else {
      // No rules: remove the file so the extension injects nothing.
      await execCapture(target, ["rm", "-f", "--", policyPath]);
    }

    const dir = `${agentDir}/extensions`;
    await execCapture(target, ["mkdir", "-p", dir]);
    await execWriteFile(
      target,
      `${dir}/${EXTENSION_FILENAME}`,
      readFileSync(ASSET, "utf8"),
    );
  } catch (err) {
    result.error = err instanceof Error ? err.message : String(err);
  }

  return result;
}

export async function syncPolicyToAll(targets: string[]): Promise<PolicySyncResult[]> {
  return Promise.all(targets.map((target) => syncPolicyToTarget(target)));
}
