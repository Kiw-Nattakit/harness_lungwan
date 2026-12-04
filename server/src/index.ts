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
import { registerKnowledgeRoutes } from "./routes/knowledge.ts";
import { registerUsageRoutes } from "./routes/usage.ts";
import { registerPolicyRoutes } from "./routes/policy.ts";
import { registerWorkspaceRoutes } from "./routes/workspaces.ts";
import { pipePreviewUpgrade, registerPreviewRoutes } from "./routes/preview.ts";
import { parsePreviewHost, previewDomain } from "./lib/preview.ts";
import { assertAuthConfig, registerAuthRoutes } from "./routes/auth.ts";
import { COOKIE_NAME, authEnabled, readCookie, verifySession } from "./lib/auth.ts";
import { proxyAiRequest } from "./routes/ai-proxy.ts";
import { registerProviderRoutes } from "./routes/providers.ts";
import { docker } from "./lib/docker.ts";
import { provisionTargets } from "./lib/provision.ts";
import { chatConfig, shutdownChats } from "./lib/chat-session.ts";
import { listProviders, proxyBaseUrl, providersFile, storageStatus } from "./lib/providers.ts";
import { syncModelsToAll } from "./lib/container-models.ts";
import { syncKnowledgeToAll } from "./lib/knowledge-sync.ts";
import { syncPolicyToAll } from "./lib/policy-sync.ts";
import { hasActivePolicy, policyFile } from "./lib/policy.ts";
import { listWorkspaces, managedContainerNames, workspacesFile } from "./lib/workspaces.ts";
import { ensureFreshPricing, readCatalogue } from "./lib/pricing.ts";
import { pruneUsage, usageFile, usageStorageStatus } from "./lib/usage-store.ts";

const PORT = Number(process.env.PORT ?? 2001);
// env allowlist + containers this console created itself (docs/WORKSPACES.md).
// The array is mutated by /api/workspaces, and every registrar holds a
// reference to it, so a new workspace is a target immediately.
const ALLOWLIST = parseAllowlist(process.env.TARGET_CONTAINERS);
for (const managed of managedContainerNames()) {
  if (!ALLOWLIST.includes(managed)) ALLOWLIST.push(managed);
}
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

// Auth guard first: it must see every request before any route does.
registerAuthRoutes(app);
assertAuthConfig();

// Preview must be mounted before every other API route: a request whose Host is
// `<container>-<port>.<PREVIEW_DOMAIN>` belongs to a dev server, not to /api.
registerPreviewRoutes(app, ALLOWLIST);

app.get("/api/health", async (c) => {
  try {
    const version = await docker.version();
    return c.json({ ok: true, docker: { reachable: true, version: version.Version } });
  } catch {
    return c.json({ ok: false, docker: { reachable: false } }, 503);
  }
});

app.get("/api/targets", async (c) => {
  const targets = await listTargets(ALLOWLIST.join(","));
  return c.json({ targets });
});

// Static description of the chat endpoint so the UI can show what it will run.
app.get("/api/chat/config", (c) => {
  const { argv, idleMs } = chatConfig();
  return c.json({ argv, idleMs });
});

// Ensure containers are running, then publish the provider config.
app.post("/api/provision", async (c) => {
  const provisioned = await provisionTargets(ALLOWLIST.join(","));
  // Push the AI provider config (placeholder tokens only) into each container.
  const synced = await syncModelsToAll(ALLOWLIST);
  // Publish the knowledge base through pi's native skills / APPEND_SYSTEM.md.
  const knowledge = await syncKnowledgeToAll(ALLOWLIST);
  // Live policy: harness-policy.md + the per-turn extension.
  const policy = await syncPolicyToAll(ALLOWLIST);
  return c.json({ provisioned, models: synced, knowledge, policy });
});

// ── AI provider config + proxy ─────────────────────────────────────────
registerProviderRoutes(app, ALLOWLIST);
registerFileRoutes(app, ALLOWLIST);
registerGitRoutes(app, ALLOWLIST);
registerKnowledgeRoutes(app, ALLOWLIST);
registerUsageRoutes(app);
registerPolicyRoutes(app, ALLOWLIST);
registerWorkspaceRoutes(app, ALLOWLIST);

// Transparent upstream proxy. pi inside a container points its baseUrl here and
// holds only a placeholder token; the real key is attached in this process.
app.all("/api/ai/:providerId/*", (c) => proxyAiRequest(c, c.req.param("providerId")));

// Static assets + SPA fallback.
app.use("/*", serveStatic({ root: "./public" }));
app.get("*", serveStatic({ path: "./public/index.html" }));

const server = serve({ fetch: app.fetch, port: PORT, hostname: "0.0.0.0" }, (info) => {
  console.log(`[harness] listening on :${info.port}`);
  console.log(`[harness] allowlist: ${ALLOWLIST.join(", ") || "(empty)"}`);
  const managed = listWorkspaces();
  if (managed.length > 0) {
    console.log(
      `[harness] managed workspaces: ${managed.length} (${workspacesFile()}) — ${managed
        .map((ws) => ws.container)
        .join(", ")}`,
    );
  }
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
  // ── Usage accounting ────────────────────────────────────────────────
  console.log(`[harness] usage log: ${usageFile()}`);
  console.log(`[harness] policy: ${policyFile()} (${hasActivePolicy() ? "live" : "empty"})`);
  console.log(
    `[harness] auth: ${authEnabled() ? "HARNESS_TOKEN required (cookie session)" : "none — bind to loopback only"}`,
  );
  const usageStorage = usageStorageStatus();
  if (!usageStorage.writable) {
    console.error(
      `[harness] !! USAGE LOG IS NOT WRITABLE: ${usageStorage.path} — ${usageStorage.error}\n` +
        "[harness] !! token usage will be read from the proxy but not persisted",
    );
  }
  const pruned = pruneUsage();
  if (pruned.dropped > 0) {
    console.log(`[harness] usage log pruned: dropped ${pruned.dropped}, kept ${pruned.kept}`);
  }
  const catalogue = readCatalogue();
  console.log(
    `[harness] pricing: ${Object.keys(catalogue.models).length} model(s) from ${catalogue.source || "(none yet)"}`,
  );
  void ensureFreshPricing()
    .then((result) => {
      if (!result) return;
      if (result.ok) console.log(`[harness] pricing refreshed: ${result.models} models`);
      else console.error(`[harness] pricing refresh failed: ${result.error}`);
    })
    .catch((err: unknown) => console.error("[harness] pricing refresh failed:", err));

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
      const results = await provisionTargets(ALLOWLIST.join(","));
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
      const synced = await syncModelsToAll(ALLOWLIST);
      for (const s of synced) {
        if (s.error) console.error(`[harness] models.json ${s.target}: ${s.error}`);
        else if (s.path) {
          console.log(`[harness] models.json ${s.target}: ${s.providerCount} provider(s) → ${s.path}`);
        }
      }

      const policy = await syncPolicyToAll(ALLOWLIST);
      for (const p of policy) {
        if (p.error) console.error(`[harness] policy ${p.target}: ${p.error}`);
        else if (p.ruleCount > 0) {
          console.log(`[harness] policy ${p.target}: ${p.ruleCount} rule(s) → ${p.path}`);
        }
      }

      const knowledge = await syncKnowledgeToAll(ALLOWLIST);
      for (const k of knowledge) {
        if (k.error) console.error(`[harness] knowledge ${k.target}: ${k.error}`);
        else if (k.skillCount + k.alwaysCount > 0) {
          console.log(
            `[harness] knowledge ${k.target}: ${k.skillCount} skill(s), ${k.alwaysCount} always-on, ` +
              `${k.requiredCount} read-first → ${k.path}`,
          );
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

  // A browser cannot send an Authorization header on a WebSocket handshake, so
  // the session cookie is the only credential here (docs/AUTH.md).
  if (authEnabled()) {
    const session = readCookie(req.headers.cookie, COOKIE_NAME);
    if (!verifySession(session)) {
      socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
  }

  // Preview sockets (HMR/dev servers) are raw-piped to the container.
  if (parsePreviewHost(req.headers.host, previewDomain())) {
    void pipePreviewUpgrade(req, socket, head, ALLOWLIST).then((handled) => {
      if (!handled) socket.destroy();
    });
    return;
  }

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
