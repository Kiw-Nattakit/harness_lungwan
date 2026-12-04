/**
 * REST: /api/knowledge — the operator's documents for the AI.
 *
 * Unlike `/api/providers`, responses carry the full text: these are the
 * operator's own instructions, not credentials. Every write republishes the
 * documents into the allowlisted containers and restarts their chat process,
 * because pi reads skills and APPEND_SYSTEM.md only at startup.
 */

import type { Hono } from "hono";

import { resetChats } from "../lib/chat-session.ts";
import {
  docFromTextFile,
  getKnowledge,
  knowledgeStorageStatus,
  KnowledgeError,
  listKnowledge,
  looksBinary,
  MAX_UPLOAD_BYTES,
  removeKnowledge,
  upsertKnowledge,
  validateKnowledgeInput,
} from "../lib/knowledge.ts";
import { syncKnowledgeToAll, type KnowledgeSyncResult } from "../lib/knowledge-sync.ts";
import { HttpError } from "../lib/targets.ts";

export function registerKnowledgeRoutes(app: Hono, allowlist: string[]): void {
  /**
   * Push the current documents into every target. A Docker failure must not fail
   * the save — the document is stored either way — so the outcome is per target.
   */
  const republish = async (): Promise<KnowledgeSyncResult[]> => {
    resetChats(allowlist);
    try {
      return await syncKnowledgeToAll(allowlist);
    } catch (err) {
      return allowlist.map((target) => ({
        target,
        path: null,
        skillCount: 0,
        alwaysCount: 0,
        requiredCount: 0,
        error: err instanceof Error ? err.message : String(err),
      }));
    }
  };

  app.get("/api/knowledge", (c) => {
    const docs = listKnowledge();
    return c.json({
      docs,
      storage: knowledgeStorageStatus(),
      published: {
        skills: docs.filter((d) => d.enabled && d.content.trim() && d.apply === "on-demand").length,
        always: docs.filter((d) => d.enabled && d.content.trim() && d.apply === "always").length,
        required: docs.filter(
          (d) => d.enabled && d.content.trim() && d.apply === "on-demand" && d.requireRead,
        ).length,
      },
    });
  });

  /** Upsert. Body: { id?, title, description, content, tags[], apply, enabled } */
  app.put("/api/knowledge", async (c) => {
    try {
      const body: unknown = await c.req.json();
      const incoming = body as Record<string, unknown>;
      const existingIds = listKnowledge().map((d) => d.id);
      const doc = validateKnowledgeInput(incoming, existingIds);
      upsertKnowledge(doc);
      const published = await republish();
      return c.json({ doc, published });
    } catch (err) {
      return fail(c, err);
    }
  });

  app.delete("/api/knowledge/:id", async (c) => {
    const id = c.req.param("id");
    if (!getKnowledge(id)) {
      return c.json(
        { error: { code: "KNOWLEDGE_NOT_FOUND", message: `no document '${id}'` } },
        404,
      );
    }
    removeKnowledge(id);
    const published = await republish();
    return c.json({ ok: true, published });
  });

  /**
   * Upload a text file as a document: `POST /api/knowledge/upload?name=rules.md`
   * with the raw bytes as the body (no multipart parsing).
   *
   * Only text is accepted — a skill is read by the model, so a PDF or a .docx
   * would land as mojibake. Convert those to Markdown first (docs/KNOWLEDGE.md).
   * Uploading the same filename again updates that document.
   */
  app.post("/api/knowledge/upload", async (c) => {
    try {
      const name = (c.req.query("name") ?? "").trim();
      if (!name) throw new KnowledgeError("BAD_FILENAME", "name is required");

      const declared = Number(c.req.header("content-length") ?? "0");
      if (declared > MAX_UPLOAD_BYTES) throw tooLarge();

      const bytes = new Uint8Array(await c.req.arrayBuffer());
      if (bytes.byteLength === 0) throw new KnowledgeError("EMPTY_FILE", "file is empty");
      if (bytes.byteLength > MAX_UPLOAD_BYTES) throw tooLarge();
      if (looksBinary(bytes)) throw notText();

      let text: string;
      try {
        text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      } catch {
        throw notText();
      }

      const existingIds = listKnowledge().map((d) => d.id);
      const doc = docFromTextFile(name, text, existingIds, { replaceExisting: true });
      const replaced = Boolean(getKnowledge(doc.id));
      upsertKnowledge(doc);
      const published = await republish();
      return c.json({ doc, replaced, published });
    } catch (err) {
      return fail(c, err);
    }
  });

  /** Re-sync without editing — e.g. after a container was down during a save. */
  app.post("/api/knowledge/sync", async (c) => {
    const published = await republish();
    return c.json({ published });
  });
}

function tooLarge(): HttpError {
  return new HttpError(
    413,
    "TOO_LARGE",
    `file exceeds ${Math.round(MAX_UPLOAD_BYTES / 1024)} KiB`,
  );
}

function notText(): KnowledgeError {
  return new KnowledgeError(
    "NOT_TEXT",
    "this file is not UTF-8 text — convert it to Markdown (.md) or plain text first",
  );
}

function fail(c: { json: (body: unknown, status: number) => Response }, err: unknown): Response {
  if (err instanceof HttpError) {
    return c.json({ error: { code: err.code, message: err.message } }, err.status as 413);
  }
  if (err instanceof KnowledgeError) {
    const status =
      err.code === "TOO_MANY_KNOWLEDGE"
        ? 409
        : err.code === "TOO_LARGE"
          ? 413
          : err.code === "NOT_TEXT"
            ? 415
            : 400;
    return c.json({ error: { code: err.code, message: err.message } }, status);
  }
  return c.json(
    { error: { code: "INTERNAL", message: err instanceof Error ? err.message : "internal error" } },
    500,
  );
}
