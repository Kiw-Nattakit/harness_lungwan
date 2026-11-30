/**
 * Workspace browsing + uploads for the composer.
 *
 * Files live inside the target container, so the browser asks the harness to
 * list them. Every path here is relative to that container's workspace root.
 */

export type Entry = { name: string; type: "dir" | "file"; size: number | null };

export type Listing = {
  root: string;
  path: string;
  parent: string | null;
  entries: Entry[];
};

export async function listFiles(target: string, path = ""): Promise<Listing> {
  const query = path ? `?path=${encodeURIComponent(path)}` : "";
  const res = await fetch(`/api/files/${encodeURIComponent(target)}${query}`);
  if (!res.ok) throw new Error(await errorText(res));
  return (await res.json()) as Listing;
}

export type Staged = { path: string; bytes: number; name: string };

/** Upload raw bytes; the server stages them at /tmp/harness-uploads. */
export async function uploadFile(target: string, file: File): Promise<Staged> {
  const res = await fetch(
    `/api/files/${encodeURIComponent(target)}?name=${encodeURIComponent(file.name)}`,
    {
      method: "POST",
      headers: { "content-type": "application/octet-stream" },
      body: file,
    },
  );
  if (!res.ok) throw new Error(await errorText(res));
  return (await res.json()) as Staged;
}

async function errorText(res: Response): Promise<string> {
  const body = await res.json().catch(() => null);
  return body?.error?.message ?? `HTTP ${res.status}`;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
