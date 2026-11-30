/**
 * REST: /api/git/:target — read-only git history for the side panel.
 *
 * `:target` goes through the allowlist first (SECURITY G1). The only
 * request-derived values are a numeric limit and a sha, both validated before
 * they reach an argv slot. Nothing here can modify a repository.
 */

import type { Hono } from "hono";

import { readCommit, readGitInfo } from "../lib/git.ts";
import { HttpError, resolveTarget } from "../lib/targets.ts";

export function registerGitRoutes(app: Hono, allowlist: string[]): void {
  app.get("/api/git/:target", async (c) => {
    try {
      const target = resolveTarget(c.req.param("target"), allowlist);
      const info = await readGitInfo(
        target,
        c.req.query("limit"),
        c.req.query("root"),
        c.req.query("branch"),
      );
      return c.json(info);
    } catch (err) {
      return fail(c, err);
    }
  });

  app.get("/api/git/:target/commit/:sha", async (c) => {
    try {
      const target = resolveTarget(c.req.param("target"), allowlist);
      const sha = c.req.param("sha");
      if (!/^[0-9a-fA-F]{4,40}$/.test(sha)) {
        throw new HttpError(400, "BAD_SHA", "sha must be 4-40 hex characters");
      }
      return c.json(await readCommit(target, sha, c.req.query("root")));
    } catch (err) {
      return fail(c, err);
    }
  });
}

function fail(c: { json: (body: unknown, status: number) => Response }, err: unknown): Response {
  if (err instanceof HttpError) {
    return c.json({ error: { code: err.code, message: err.message } }, err.status as 400);
  }
  return c.json(
    { error: { code: "INTERNAL", message: err instanceof Error ? err.message : "internal error" } },
    500,
  );
}
