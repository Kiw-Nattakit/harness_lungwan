/**
 * Managed workspaces — containers the console is allowed to create itself.
 *
 * This is the one deliberate relaxation of "the harness never creates
 * containers" (docs/SECURITY.md §2.5). The rules that keep it narrow:
 *
 *   - the name is generated here and always `harness-ws-<name>`; the proxy only
 *     allows create/delete/stop for that prefix (proxy/deny-overlay.cfg)
 *   - the image comes from a server-side template (env), never from the browser
 *   - the HostConfig is built in this process: no HostConfig, Binds or
 *     Privileged flag from the client is ever forwarded
 *   - the registry below is the only source of "which workspaces exist", so a
 *     request cannot address an arbitrary container on the host
 */

import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export type WorkspaceTemplate = {
  id: string;
  label: string;
  image: string;
  /** CPU cores, fractional allowed. */
  cpus: number;
  memoryMb: number;
  pidsLimit: number;
  description?: string;
};

export type Workspace = {
  /** Logical name without the prefix (`demo`). */
  name: string;
  /** Real container name (`harness-ws-demo`). */
  container: string;
  template: string;
  image: string;
  volume: string;
  createdAt: string;
};

export class WorkspaceError extends Error {
  code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "WorkspaceError";
    this.code = code;
  }
}

export const CONTAINER_PREFIX = "harness-ws-";
export const MAX_WORKSPACES = 32;

const NAME_RE = /^[a-z0-9](?:[a-z0-9-]{0,28}[a-z0-9])?$/;
const TEMPLATE_ID_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;

export function workspacesFile(): string {
  return process.env.WORKSPACES_FILE ?? "/data/workspaces.json";
}

export function containerName(name: string): string {
  return `${CONTAINER_PREFIX}${name}`;
}

export function volumeName(name: string): string {
  return `${CONTAINER_PREFIX}${name}-data`;
}

/** Docker names: lower case, digits, `-`; not starting/ending with a hyphen. */
export function validateWorkspaceName(raw: unknown): string {
  const name = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  if (!NAME_RE.test(name)) {
    throw new WorkspaceError(
      "BAD_WORKSPACE_NAME",
      "name must be 1-30 chars of a-z, 0-9 and '-', not starting or ending with '-'",
    );
  }
  return name;
}

function clamp(raw: unknown, min: number, max: number, fallback: number): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

/**
 * Templates come from `WORKSPACE_TEMPLATES` (JSON array) or a single default
 * built from `WORKSPACE_IMAGE`. A malformed env value falls back to the default
 * rather than leaving the operator without any way to create a workspace.
 */
export function templates(): WorkspaceTemplate[] {
  const defaultImage = process.env.WORKSPACE_IMAGE?.trim() || "ai-sandbox:latest";
  const fallback: WorkspaceTemplate = {
    id: "default",
    label: "Default",
    image: defaultImage,
    cpus: 2,
    memoryMb: 4096,
    pidsLimit: 1024,
  };

  const raw = process.env.WORKSPACE_TEMPLATES?.trim();
  if (!raw) return [fallback];

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    console.warn("[workspaces] WORKSPACE_TEMPLATES is not valid JSON — using the default template");
    return [fallback];
  }
  if (!Array.isArray(parsed)) return [fallback];

  const out: WorkspaceTemplate[] = [];
  for (const entry of parsed) {
    if (!entry || typeof entry !== "object") continue;
    const item = entry as Record<string, unknown>;
    const id = typeof item.id === "string" ? item.id.trim().toLowerCase() : "";
    const image = typeof item.image === "string" ? item.image.trim() : "";
    if (!TEMPLATE_ID_RE.test(id) || !image) continue;
    if (out.some((template) => template.id === id)) continue;
    out.push({
      id,
      label: typeof item.label === "string" && item.label.trim() ? item.label.trim() : id,
      image,
      cpus: clamp(item.cpus, 0.5, 16, 2),
      memoryMb: Math.trunc(clamp(item.memoryMb, 512, 32768, 4096)),
      pidsLimit: Math.trunc(clamp(item.pidsLimit, 128, 8192, 1024)),
      ...(typeof item.description === "string" ? { description: item.description } : {}),
    });
  }
  return out.length > 0 ? out : [fallback];
}

export function findTemplate(id: unknown): WorkspaceTemplate {
  const list = templates();
  const wanted = typeof id === "string" && id.trim() ? id.trim().toLowerCase() : list[0]!.id;
  const found = list.find((template) => template.id === wanted);
  if (!found) {
    throw new WorkspaceError(
      "UNKNOWN_TEMPLATE",
      `unknown template '${wanted}' (have: ${list.map((t) => t.id).join(", ")})`,
    );
  }
  return found;
}

// ── Registry ───────────────────────────────────────────────────────────

type Registry = { version: 1; workspaces: Workspace[] };

let cache: { mtimeMs: number; registry: Registry } | null = null;
const warned = new Set<string>();

export function listWorkspaces(): Workspace[] {
  const file = workspacesFile();
  try {
    const stat = statSync(file);
    if (cache && cache.mtimeMs === stat.mtimeMs) return cache.registry.workspaces;
    const parsed = JSON.parse(readFileSync(file, "utf8")) as Partial<Registry>;
    const workspaces = Array.isArray(parsed.workspaces)
      ? parsed.workspaces.filter(
          (ws): ws is Workspace =>
            Boolean(ws) && typeof ws === "object" && typeof ws.container === "string",
        )
      : [];
    const registry: Registry = { version: 1, workspaces };
    cache = { mtimeMs: stat.mtimeMs, registry };
    return registry.workspaces;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== "ENOENT" && !warned.has(file)) {
      warned.add(file);
      console.warn(`[workspaces] cannot read ${file}: ${(err as Error).message}`);
    }
    return cache?.registry.workspaces ?? [];
  }
}

export function getWorkspace(name: string): Workspace | undefined {
  return listWorkspaces().find((ws) => ws.name === name);
}

function writeRegistry(workspaces: Workspace[]): void {
  const file = workspacesFile();
  const registry: Registry = { version: 1, workspaces };
  try {
    mkdirSync(dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(registry, null, 2)}\n`, { mode: 0o600 });
    renameSync(tmp, file);
    cache = { mtimeMs: statSync(file).mtimeMs, registry };
  } catch (err) {
    console.warn(`[workspaces] CANNOT PERSIST registry to ${file}: ${(err as Error).message}`);
    cache = { mtimeMs: 0, registry };
  }
}

export function addWorkspace(ws: Workspace): void {
  const current = listWorkspaces();
  if (current.some((entry) => entry.name === ws.name)) {
    throw new WorkspaceError("WORKSPACE_EXISTS", `workspace '${ws.name}' already exists`);
  }
  if (current.length >= MAX_WORKSPACES) {
    throw new WorkspaceError("TOO_MANY_WORKSPACES", `at most ${MAX_WORKSPACES} workspaces`);
  }
  writeRegistry([...current, ws]);
}

export function removeWorkspace(name: string): void {
  writeRegistry(listWorkspaces().filter((ws) => ws.name !== name));
}

/** Container names owned by the console — merged into the allowlist at boot. */
export function managedContainerNames(): string[] {
  return listWorkspaces().map((ws) => ws.container);
}
