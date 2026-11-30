/**
 * harness-web entrypoint.
 *
 * Hono serves the API and the built React assets. It holds no pi binary and runs
 * no model itself: the AI lives in the target containers and the only thing this
 * process keeps is the provider credential used by the proxy (docs/AI-PROXY.md).
 */

import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
import { WebSocketServer } from "ws";

import { HttpError, parseAllowlist } from "./lib/targets.ts";
import { listTargets } from "./routes/targets.ts";
import { attachChat } from "./routes/chat.ts";
import { registerFileRoutes } from "./routes/files.ts";
import { registerGitRoutes } from "./routes/git.ts";
import { proxyAiRequest } from "./routes/ai-proxy.ts";
import { registerProviderRoutes } from "./routes/providers.ts";
import { docker } from "./lib/docker.ts";
import { provisionTargets } from "./lib/provision.ts";
import { chatConfig, shutdownChats } from "./lib/chat-session.ts";
import { listProviders, proxyBaseUrl, providersFile, storageStatus } from "./lib/providers.ts";
import { syncModelsToAll } from "./lib/container-models.ts";

const PORT = Number(process.env.PORT ?? 2001);
const ALLOWLIST = parseAllowlist(process.env.TARGET_CONTAINERS);
const AUTO_PROVISION = process.env.AUTO_PROVISION !== "0";

if (ALLOWLIST.length === 0) {
  console.error("[harness] TARGET_CONTAINERS is empty — every attach will be rejected (403).");
}

const app = new Hono();

app.onError((err, c) => {
  if (err instanceof HttpError) {
    return c.json({ error: { code: err.code, message: err.message } }, err.status as 403);
  }
  console.error("[harness] unhandled:", err);
  return c.json({ error: { code: "INTERNAL", message: "internal error" } }, 500);
});

app.get("/api/health", async (c) => {
  try {
    const version = await docker.version();
    return c.json({ ok: true, docker: { reachable: true, version: version.Version } });
  } catch {
    return c.json({ ok: false, docker: { reachable: false } }, 503);
  }
});

app.get("/api/targets", async (c) => {
  const targets = await listTargets(process.env.TARGET_CONTAINERS);
  return c.json({ targets });
});

// Static description of the chat endpoint so the UI can show what it will run.
app.get("/api/chat/config", (c) => {
  const { argv, idleMs } = chatConfig();
  return c.json({ argv, idleMs });
});

// Ensure containers are running, then publish the provider config.
app.post("/api/provision", async (c) => {
  const provisioned = await provisionTargets(process.env.TARGET_CONTAINERS);
  // Push the AI provider config (placeholder tokens only) into each container.
  const synced = await syncModelsToAll(parseAllowlist(process.env.TARGET_CONTAINERS));
  return c.json({ provisioned, models: synced });
});

// ── AI provider config + proxy ─────────────────────────────────────────
registerProviderRoutes(app, ALLOWLIST);
registerFileRoutes(app, ALLOWLIST);
registerGitRoutes(app, ALLOWLIST);

// Transparent upstream proxy. pi inside a container points its baseUrl here and
// holds only a placeholder token; the real key is attached in this process.
app.all("/api/ai/:providerId/*", (c) => proxyAiRequest(c, c.req.param("providerId")));

// Static assets + SPA fallback.
app.use("/*", serveStatic({ root: "./public" }));
app.get("*", serveStatic({ path: "./public/index.html" }));

const server = serve({ fetch: app.fetch, port: PORT, hostname: "0.0.0.0" }, (info) => {
  console.log(`[harness] listening on :${info.port}`);
  console.log(`[harness] allowlist: ${ALLOWLIST.join(", ") || "(empty)"}`);
  console.log(`[harness] docker: ${process.env.DOCKER_HOST ?? "(unset)"}`);
  console.log(`[harness] auto-provision: ${AUTO_PROVISION}`);
  const chat = chatConfig();
  console.log(`[harness] chat: ${chat.argv.join(" ")}  idle: ${Math.round(chat.idleMs / 1000)}s`);
  console.log(`[harness] providers: ${providersFile()}`);
  console.log(`[harness] ai proxy: ${proxyBaseUrl()}/api/ai/<provider>`);
  const storage = storageStatus();
  if (storage.writable) {
    console.log(`[harness] provider storage: OK (${storage.path})`);
  } else {
    console.error(
      `[harness] !! PROVIDER CONFIG IS NOT PERSISTED: ${storage.path} — ${storage.error}\n` +
        "[harness] !! Keys entered in the UI will be lost on restart. Mount a writable volume at /data.",
    );
  }
  const configured = listProviders().filter((p) => p.enabled && p.models.length > 0);
  if (configured.length === 0) {
    console.log("[harness] no AI providers configured — open Settings → AI Providers");
  }
});

// Start stopped containers on boot, unless AUTO_PROVISION=0. Fire-and-forget:
// the targets endpoint still answers while this runs.
if (AUTO_PROVISION) {
  void (async () => {
    try {
      const results = await provisionTargets(process.env.TARGET_CONTAINERS);
      for (const r of results) {
        if (r.error) {
          console.error(`[harness] provision ${r.name}: ${r.error}`);
        } else {
          console.log(
            `[harness] provision ${r.name}: ${r.started ? "container started" : "container running"}`,
          );
        }
      }

      // Publish the provider config (placeholder tokens only) into each target.
      const synced = await syncModelsToAll(parseAllowlist(process.env.TARGET_CONTAINERS));
      for (const s of synced) {
        if (s.error) console.error(`[harness] models.json ${s.target}: ${s.error}`);
        else if (s.path) {
          console.log(`[harness] models.json ${s.target}: ${s.providerCount} provider(s) → ${s.path}`);
        }
      }
    } catch (err) {
      console.error("[harness] auto-provision failed:", err);
    }
  })();
}

// ── WebSocket upgrade, handled separately from Hono ────────────────────
const wss = new WebSocketServer({ noServer: true });

server.on("upgrade", (req, socket, head) => {
  const url = new URL(req.url ?? "/", "http://localhost");

  const chat = /^\/api\/chat\/([^/]+)$/.exec(url.pathname);
  if (chat) {
    wss.handleUpgrade(req, socket, head, (ws) => {
      const target = decodeSegment(chat[1]);
      if (target === null) {
        ws.close(4400, "malformed path");
        return;
      }
      attachChat(ws, { target }, ALLOWLIST);
    });
    return;
  }

  // Only the chat socket exists now.
  socket.destroy();
});

/** decodeURIComponent that returns null instead of throwing on bad input. */
function decodeSegment(raw: string | undefined): string | null {
  if (raw === undefined) return null;
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}

for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, () => {
    console.log(`[harness] ${sig} — shutting down`);
    shutdownChats();
    server.close();
    process.exit(0);
  });
}
