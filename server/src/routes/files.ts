/**
 * REST: /api/files/:target — browse the container's workspace and stage uploads.
 *
 * The browser cannot read the container's filesystem, so tagging a file in the
 * composer needs a small browse API. Two hard rules:
 *
 *   1. `:target` is resolved against TARGET_CONTAINERS before any Docker call.
 *   2. `path` is always relative to the container's own workspace root and any
 *      `..` segment is rejected (lib/workspace.ts).
 *
 * Uploads land in /tmp/harness-uploads inside the container — deliberately NOT
 * in the workspace, so tagging a file never dirties the operator's git status.
 */

import type { Hono } from "hono";

import { HttpError, resolveTarget } from "../lib/targets.ts";
import { listDirectory, stageUpload } from "../lib/workspace.ts";

const MAX_UPLOAD_BYTES = 16 * 1024 * 1024; // 16 MiB

export function registerFileRoutes(app: Hono, allowlist: string[]): void {
  app.get("/api/files/:target", async (c) => {
    try {
      const target = resolveTarget(c.req.param("target"), allowlist);
      const listing = await listDirectory(target, c.req.query("path"));
      return c.json(listing);
    } catch (err) {
      return fail(c, err);
    }
  });

  /**
   * Raw-body upload: `POST /api/files/:target?name=report.pdf` with the bytes as
   * the request body. Avoids multipart parsing and keeps the payload opaque.
   */
  app.post("/api/files/:target", async (c) => {
    try {
      const target = resolveTarget(c.req.param("target"), allowlist);
      const name = c.req.query("name") ?? "";
      if (!name.trim()) throw new HttpError(400, "BAD_FILENAME", "name is required");

      const declared = Number(c.req.header("content-length") ?? "0");
      if (declared > MAX_UPLOAD_BYTES) {
        throw new HttpError(413, "TOO_LARGE", "file exceeds 16 MiB");
      }

      const body = await c.req.arrayBuffer();
      if (body.byteLength === 0) throw new HttpError(400, "EMPTY_FILE", "file is empty");
      if (body.byteLength > MAX_UPLOAD_BYTES) {
        throw new HttpError(413, "TOO_LARGE", "file exceeds 16 MiB");
      }

      const staged = await stageUpload(target, name, Buffer.from(body));
      return c.json(staged);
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
