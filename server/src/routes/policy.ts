/**
 * REST: /api/policy — rules that apply to the running AI (docs/POLICY.md).
 *
 * A save republishes `harness-policy.md` into every container. The chat process
 * is restarted **only** when the presence of policy changes (none → some, or the
 * last rule removed), because that is when the extension must be (un)loaded.
 * Editing the text of an existing rule does not restart anything: the extension
 * reads the file on the next turn.
 */

import type { Hono } from "hono";

import { resetChats } from "../lib/chat-session.ts";
import {
  getPolicy,
  hasActivePolicy,
  listPolicy,
  PolicyError,
  policyStorageStatus,
  removePolicy,
  upsertPolicy,
  validatePolicyInput,
} from "../lib/policy.ts";
import { syncPolicyToAll, type PolicySyncResult } from "../lib/policy-sync.ts";

export function registerPolicyRoutes(app: Hono, allowlist: string[]): void {
  const republish = async (restart: boolean): Promise<PolicySyncResult[]> => {
    if (restart) resetChats(allowlist);
    try {
      return await syncPolicyToAll(allowlist);
    } catch (err) {
      return allowlist.map((target) => ({
        target,
        path: null,
        ruleCount: 0,
        error: err instanceof Error ? err.message : String(err),
      }));
    }
  };

  app.get("/api/policy", (c) => {
    const rules = listPolicy();
    return c.json({
      rules,
      storage: policyStorageStatus(),
      live: hasActivePolicy(),
      maxRules: 32,
    });
  });

  /** Upsert. Body: { id?, title, content, enabled } */
  app.put("/api/policy", async (c) => {
    try {
      const body = (await c.req.json()) as Record<string, unknown>;
      const before = hasActivePolicy();
      const rule = validatePolicyInput(
        body,
        listPolicy().map((entry) => entry.id),
      );
      upsertPolicy(rule);
      const after = hasActivePolicy();
      const restart = before !== after;
      const published = await republish(restart);
      return c.json({ rule, restart, published });
    } catch (err) {
      return fail(c, err);
    }
  });

  app.delete("/api/policy/:id", async (c) => {
    const id = c.req.param("id");
    if (!getPolicy(id)) {
      return c.json({ error: { code: "POLICY_NOT_FOUND", message: `no rule '${id}'` } }, 404);
    }
    const before = hasActivePolicy();
    removePolicy(id);
    const after = hasActivePolicy();
    const restart = before !== after;
    const published = await republish(restart);
    return c.json({ ok: true, restart, published });
  });

  /** Re-sync without editing (e.g. after a container was down during a save). */
  app.post("/api/policy/sync", async (c) => {
    const published = await republish(false);
    return c.json({ published });
  });
}

function fail(c: { json: (body: unknown, status: number) => Response }, err: unknown): Response {
  if (err instanceof PolicyError) {
    const status = err.code === "TOO_MANY_RULES" ? 409 : 400;
    return c.json({ error: { code: err.code, message: err.message } }, status);
  }
  return c.json(
    { error: { code: "INTERNAL", message: err instanceof Error ? err.message : "internal error" } },
    500,
  );
}
