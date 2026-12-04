/**
 * REST: /api/providers — AI provider configuration.
 *
 * Keys are write-only from the browser's point of view: every response masks
 * them, and there is no endpoint that returns a full key. The Settings UI can
 * therefore sit on an untrusted screen without leaking credentials.
 */

import type { Hono } from "hono";

import { modelsUrl } from "../lib/ai-forward.ts";
import { clearBalanceCache } from "../lib/balance.ts";
import { syncModelsToAll, type SyncResult } from "../lib/container-models.ts";
import { resetChats } from "../lib/chat-session.ts";
import {
  getProvider,
  ProviderError,
  publicProviders,
  removeProvider,
  storageStatus,
  toPublic,
  upsertProvider,
  validateBaseUrl,
  validateProviderInput,
} from "../lib/providers.ts";

export function registerProviderRoutes(app: Hono, allowlist: string[]): void {
  /**
   * Republish models.json into every allowlisted container after a config change.
   * Failure here must not fail the save — the config is valid, Docker may just be
   * down — so the outcome is reported per target instead.
   */
  const republish = async (): Promise<SyncResult[]> => {
    // pi loads models.json at startup, so any running chat must be restarted or
    // it will reject the new models with "Model not found".
    resetChats(allowlist);
    // A changed key/baseUrl makes any cached balance wrong.
    clearBalanceCache();
    try {
      return await syncModelsToAll(allowlist);
    } catch (err) {
      return allowlist.map((target) => ({
        target,
        path: null,
        providerCount: 0,
        error: err instanceof Error ? err.message : String(err),
      }));
    }
  };

  app.get("/api/providers", (c) => {
    return c.json({ providers: publicProviders(), storage: storageStatus() });
  });

  /** Upsert. Body: { id, label, type, baseUrl, apiKey, models[], enabled } */
  app.put("/api/providers", async (c) => {
    try {
      const body: unknown = await c.req.json();
      const incoming = body as Record<string, unknown>;

      // Keeping the existing key when the field is left blank lets the UI edit
      // a provider without ever having to hold the secret.
      const existing = typeof incoming.id === "string" ? getProvider(incoming.id) : undefined;
      const patch = { ...incoming };
      if (existing && !incoming.apiKey) patch.apiKey = existing.apiKey;

      const provider = validateProviderInput(patch);
      upsertProvider(provider);
      const published = await republish();
      return c.json({ provider: toPublic(provider), published });
    } catch (err) {
      return providerErrorResponse(c, err);
    }
  });

  app.delete("/api/providers/:id", async (c) => {
    const id = c.req.param("id");
    if (!getProvider(id)) {
      return c.json({ error: { code: "PROVIDER_NOT_FOUND", message: `no provider '${id}'` } }, 404);
    }
    removeProvider(id);
    const published = await republish();
    return c.json({ ok: true, published });
  });

  /**
   * Test a provider before saving: fetches its model list with the real key.
   * Body: { id?, baseUrl, apiKey, type }
   */
  app.post("/api/providers/test", async (c) => {
    try {
      const body = (await c.req.json()) as Record<string, unknown>;
      const id = typeof body.id === "string" ? body.id : "";
      const existing = id ? getProvider(id) : undefined;

      const baseUrl = validateBaseUrl(body.baseUrl);
      const apiKey =
        typeof body.apiKey === "string" && body.apiKey.trim()
          ? body.apiKey.trim()
          : (existing?.apiKey ?? "");
      if (!apiKey) throw new ProviderError("BAD_API_KEY", "apiKey is required");
      if (/[\r\n]/.test(apiKey)) throw new ProviderError("BAD_API_KEY", "apiKey must be one line");

      const type = body.type === "anthropic-messages" ? "anthropic-messages" : "openai-completions";
      const url = modelsUrl(baseUrl);

      const headers: Record<string, string> = { accept: "application/json" };
      if (type === "anthropic-messages") {
        headers["x-api-key"] = apiKey;
        headers["anthropic-version"] = "2023-06-01";
      } else {
        headers.authorization = `Bearer ${apiKey}`;
      }

      const res = await fetch(url, { headers, signal: AbortSignal.timeout(20_000) });
      const text = await res.text();

      if (!res.ok) {
        return c.json(
          {
            ok: false,
            status: res.status,
            message: `upstream returned ${res.status}: ${text.slice(0, 300)}`,
          },
          200,
        );
      }

      return c.json({ ok: true, status: res.status, models: parseModelList(text) });
    } catch (err) {
      return providerErrorResponse(c, err);
    }
  });

}

function parseModelList(body: string): { id: string; name?: string }[] {
  try {
    const parsed = JSON.parse(body) as { data?: unknown; models?: unknown };
    const list = Array.isArray(parsed.data)
      ? parsed.data
      : Array.isArray(parsed.models)
        ? parsed.models
        : [];
    return list
      .map((entry) => {
        if (typeof entry === "string") return { id: entry };
        const obj = entry as Record<string, unknown>;
        const id = typeof obj.id === "string" ? obj.id : undefined;
        if (!id) return null;
        const name = typeof obj.display_name === "string" ? obj.display_name : undefined;
        return name ? { id, name } : { id };
      })
      .filter((m): m is { id: string; name?: string } => m !== null)
      .slice(0, 200);
  } catch {
    return [];
  }
}

function providerErrorResponse(c: { json: (body: unknown, status: number) => Response }, err: unknown) {
  if (err instanceof ProviderError) {
    const status = err.code === "TOO_MANY_PROVIDERS" ? 409 : 400;
    return c.json({ error: { code: err.code, message: err.message } }, status);
  }
  return c.json(
    { error: { code: "INTERNAL", message: err instanceof Error ? err.message : "internal error" } },
    500,
  );
}
