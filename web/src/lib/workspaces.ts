/**
 * Managed workspaces client — talks to /api/workspaces.
 *
 * The console creates these containers itself (docs/WORKSPACES.md); the browser
 * only sends a name and a template id, never an image or a Docker config.
 */

export type WorkspaceTemplate = {
  id: string;
  label: string;
  image: string;
  cpus: number;
  memoryMb: number;
  pidsLimit: number;
  description?: string;
};

export type WorkspaceRow = {
  name: string;
  container: string;
  template: string;
  image: string;
  volume: string;
  createdAt: string;
  running: boolean;
  error: string | null;
};

export type WorkspaceListing = {
  workspaces: WorkspaceRow[];
  templates: WorkspaceTemplate[];
  max: number;
  network: string;
  preview: { enabled: boolean; domain: string; pathPrefix: string };
};

export async function fetchWorkspaces(): Promise<WorkspaceListing> {
  const res = await fetch("/api/workspaces");
  if (!res.ok) throw new Error(await errorText(res));
  return (await res.json()) as WorkspaceListing;
}

export async function createWorkspace(input: {
  name: string;
  template: string;
}): Promise<{ workspace: WorkspaceRow; running: boolean; sync: Record<string, unknown> }> {
  const res = await fetch("/api/workspaces", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error(await errorText(res));
  return (await res.json()) as { workspace: WorkspaceRow; running: boolean; sync: Record<string, unknown> };
}

export async function deleteWorkspace(name: string, purge = false): Promise<void> {
  const res = await fetch(`/api/workspaces/${encodeURIComponent(name)}${purge ? "?purge=1" : ""}`, {
    method: "DELETE",
  });
  if (!res.ok) throw new Error(await errorText(res));
}

export async function startWorkspace(name: string): Promise<void> {
  const res = await fetch(`/api/workspaces/${encodeURIComponent(name)}/start`, { method: "POST" });
  if (!res.ok) throw new Error(await errorText(res));
}

export async function stopWorkspace(name: string): Promise<void> {
  const res = await fetch(`/api/workspaces/${encodeURIComponent(name)}/stop`, { method: "POST" });
  if (!res.ok) throw new Error(await errorText(res));
}

async function errorText(res: Response): Promise<string> {
  const body = await res.json().catch(() => null);
  return body?.error?.message ?? `HTTP ${res.status}`;
}
