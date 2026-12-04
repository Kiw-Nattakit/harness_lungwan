/**
 * Knowledge base client — talks to /api/knowledge.
 *
 * Unlike providers there is nothing to mask: these are the operator's own
 * instructions. The full text comes back so it can be edited in place.
 */

export type ApplyMode = "always" | "on-demand";

export type KnowledgeDoc = {
  id: string;
  title: string;
  description: string;
  content: string;
  tags: string[];
  apply: ApplyMode;
  enabled: boolean;
  /** on-demand only: the agent may not write/edit/run bash until it read this. */
  requireRead: boolean;
  updatedAt: string;
};

export type KnowledgeStorage = { path: string; writable: boolean; error: string | null };

export type KnowledgeCounts = { skills: number; always: number; required: number };

/** What the harness managed to publish into each container. */
export type KnowledgePublished = {
  target: string;
  path: string | null;
  skillCount: number;
  alwaysCount: number;
  requiredCount: number;
  error: string | null;
};

export type KnowledgeListing = {
  docs: KnowledgeDoc[];
  storage: KnowledgeStorage;
  published: KnowledgeCounts;
};

export async function fetchKnowledge(): Promise<KnowledgeListing> {
  const res = await fetch("/api/knowledge");
  if (!res.ok) throw new Error(await errorText(res));
  return (await res.json()) as KnowledgeListing;
}

export type KnowledgeInput = {
  id?: string;
  title: string;
  description: string;
  content: string;
  tags: string[];
  apply: ApplyMode;
  enabled: boolean;
  requireRead: boolean;
};

export async function saveKnowledge(
  input: KnowledgeInput,
): Promise<{ doc: KnowledgeDoc; published: KnowledgePublished[] }> {
  const res = await fetch("/api/knowledge", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error(await errorText(res));
  return (await res.json()) as { doc: KnowledgeDoc; published: KnowledgePublished[] };
}

export async function deleteKnowledge(id: string): Promise<KnowledgePublished[]> {
  const res = await fetch(`/api/knowledge/${encodeURIComponent(id)}`, { method: "DELETE" });
  if (!res.ok) throw new Error(await errorText(res));
  const data = (await res.json()) as { published?: KnowledgePublished[] };
  return data.published ?? [];
}

export async function syncKnowledge(): Promise<KnowledgePublished[]> {
  const res = await fetch("/api/knowledge/sync", { method: "POST" });
  if (!res.ok) throw new Error(await errorText(res));
  const data = (await res.json()) as { published?: KnowledgePublished[] };
  return data.published ?? [];
}

/**
 * Upload a text file as a document. Text/Markdown/code only — the body becomes
 * a skill the model reads, so binary formats are rejected with 415.
 * Uploading the same filename again updates the document it created before.
 */
export async function uploadKnowledgeFile(
  file: File,
): Promise<{ doc: KnowledgeDoc; replaced: boolean; published: KnowledgePublished[] }> {
  const res = await fetch(`/api/knowledge/upload?name=${encodeURIComponent(file.name)}`, {
    method: "POST",
    headers: { "content-type": "application/octet-stream" },
    body: file,
  });
  if (!res.ok) throw new Error(await errorText(res));
  return (await res.json()) as {
    doc: KnowledgeDoc;
    replaced: boolean;
    published: KnowledgePublished[];
  };
}

async function errorText(res: Response): Promise<string> {
  const body = await res.json().catch(() => null);
  return body?.error?.message ?? `HTTP ${res.status}`;
}
