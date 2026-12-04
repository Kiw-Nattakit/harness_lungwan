/**
 * REST: /api/workspaces — containers the console creates for a project.
 *
 * This is the only place the harness asks Docker to *create* something. The
 * boundary is deliberate and narrow (docs/WORKSPACES.md):
 *
 *   - the client sends a name and a template id; nothing else
 *   - the image and every resource limit come from a server-side template
 *   - the container name is always `harness-ws-<name>`, which is the only
 *     prefix the socket proxy lets through for create/delete/stop
 *   - only workspaces recorded in the harness registry can be addressed later
 */

import type { Hono } from "hono";

import { resetChat } from "../lib/chat-session.ts";
import { syncModelsToTarget } from "../lib/container-models.ts";
import {
  containerExists,
  createWorkspaceContainer,
  getContainerInfo,
  removeContainer,
  removeVolume,
  startContainer,
  stopContainer,
  waitForRunning,
} from "../lib/docker.ts";
import { syncKnowledgeToTarget } from "../lib/knowledge-sync.ts";
import { syncPolicyToTarget } from "../lib/policy-sync.ts";
import { PREVIEW_PREFIX, previewDomain, previewEnabled } from "../lib/preview.ts";
import {
  addWorkspace,
  containerName,
  findTemplate,
  getWorkspace,
  listWorkspaces,
  MAX_WORKSPACES,
  removeWorkspace,
  templates,
  validateWorkspaceName,
  volumeName,
  WorkspaceError,
  type Workspace,
} from "../lib/workspaces.ts";

/** Docker network a workspace joins so `pi` can reach the AI proxy. */
function workspaceNetwork(): string {
  return process.env.WORKSPACE_NETWORK?.trim() || "harness-net";
}

/** Publish models.json + knowledge + policy into a fresh workspace. */
async function syncWorkspace(container: string) {
  const [models, knowledge, policy] = await Promise.all([
    syncModelsToTarget(container),
    syncKnowledgeToTarget(container),
    syncPolicyToTarget(container),
  ]);
  return { models, knowledge, policy };
}

function workspaceView(ws: Workspace) {
  return {
    name: ws.name,
    container: ws.container,
    template: ws.template,
    image: ws.image,
    volume: ws.volume,
    createdAt: ws.createdAt,
  };
}

export function registerWorkspaceRoutes(app: Hono, allowlist: string[]): void {
  app.get("/api/workspaces", async (c) => {
    const list = await Promise.all(
      listWorkspaces().map(async (ws) => {
        try {
          const info = await getContainerInfo(ws.container);
          return { ...workspaceView(ws), running: Boolean(info.State?.Running), error: null };
        } catch (err) {
          return {
            ...workspaceView(ws),
            running: false,
            error: err instanceof Error ? err.message : String(err),
          };
        }
      }),
    );
    return c.json({
      workspaces: list,
      templates: templates(),
      max: MAX_WORKSPACES,
      network: workspaceNetwork(),
      preview: {
        enabled: previewEnabled(),
        domain: previewDomain(),
        pathPrefix: PREVIEW_PREFIX,
      },
    });
  });

  /** Body: { name, template? } */
  app.post("/api/workspaces", async (c) => {
    let created: string | null = null;
    try {
      const body = (await c.req.json()) as Record<string, unknown>;
      const name = validateWorkspaceName(body.name);
      const template = findTemplate(body.template);
      const container = containerName(name);

      if (getWorkspace(name)) {
        throw new WorkspaceError("WORKSPACE_EXISTS", `workspace '${name}' already exists`);
      }
      if (await containerExists(container)) {
        throw new WorkspaceError(
          "CONTAINER_EXISTS",
          `a container named '${container}' already exists — remove it first`,
        );
      }

      await createWorkspaceContainer({
        container,
        image: template.image,
        volume: volumeName(name),
        cpus: template.cpus,
        memoryMb: template.memoryMb,
        pidsLimit: template.pidsLimit,
        network: workspaceNetwork(),
      });
      created = container;

      const ws: Workspace = {
        name,
        container,
        template: template.id,
        image: template.image,
        volume: volumeName(name),
        createdAt: new Date().toISOString(),
      };
      addWorkspace(ws);
      if (!allowlist.includes(container)) allowlist.push(container);

      const ready = await waitForRunning(container).then(
        () => true,
        () => false,
      );
      const sync = await syncWorkspace(container);
      return c.json({ workspace: workspaceView(ws), running: ready, sync });
    } catch (err) {
      // A half-created container would block the name forever; clean it up.
      if (created) await removeContainer(created).catch(() => undefined);
      return fail(c, err);
    }
  });

  /** DELETE /api/workspaces/:name?purge=1 — purge also removes the data volume. */
  app.delete("/api/workspaces/:name", async (c) => {
    try {
      const name = validateWorkspaceName(c.req.param("name"));
      const ws = getWorkspace(name);
      if (!ws) {
        return c.json(
          { error: { code: "WORKSPACE_NOT_FOUND", message: `no workspace '${name}'` } },
          404,
        );
      }
      const purge = c.req.query("purge") === "1";

      resetChat(ws.container);
      await removeContainer(ws.container).catch(() => undefined);
      let purged = false;
      if (purge) {
        purged = await removeVolume(ws.volume).then(
          () => true,
          () => false,
        );
      }

      removeWorkspace(name);
      const index = allowlist.indexOf(ws.container);
      if (index >= 0) allowlist.splice(index, 1);

      return c.json({ ok: true, purged });
    } catch (err) {
      return fail(c, err);
    }
  });

  app.post("/api/workspaces/:name/start", async (c) => {
    try {
      const ws = requireWorkspace(c.req.param("name"));
      await startContainer(ws.container);
      await waitForRunning(ws.container).catch(() => undefined);
      return c.json({ ok: true, running: true });
    } catch (err) {
      return fail(c, err);
    }
  });

  app.post("/api/workspaces/:name/stop", async (c) => {
    try {
      const ws = requireWorkspace(c.req.param("name"));
      // The chat process would otherwise keep the container from stopping
      // gracefully; drop it first.
      resetChat(ws.container);
      await stopContainer(ws.container);
      return c.json({ ok: true, running: false });
    } catch (err) {
      return fail(c, err);
    }
  });
}

function requireWorkspace(raw: string | undefined): Workspace {
  const name = validateWorkspaceName(raw ?? "");
  const ws = getWorkspace(name);
  if (!ws) throw new WorkspaceError("WORKSPACE_NOT_FOUND", `no workspace '${name}'`);
  return ws;
}

function fail(c: { json: (body: unknown, status: number) => Response }, err: unknown): Response {
  if (err instanceof WorkspaceError) {
    const status =
      err.code === "WORKSPACE_NOT_FOUND"
        ? 404
        : err.code === "WORKSPACE_EXISTS" || err.code === "CONTAINER_EXISTS" ||
            err.code === "TOO_MANY_WORKSPACES"
          ? 409
          : 400;
    return c.json({ error: { code: err.code, message: err.message } }, status);
  }
  return c.json(
    { error: { code: "INTERNAL", message: err instanceof Error ? err.message : "internal error" } },
    500,
  );
}
