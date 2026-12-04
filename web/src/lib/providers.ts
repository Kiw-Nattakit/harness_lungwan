/**
 * AI provider client — talks to /api/providers.
 *
 * The browser never receives a full API key: every response carries only
 * `apiKeyPreview`. Saving an unchanged provider leaves the key field blank and
 * the server keeps the stored secret.
 */

export type ProviderType = "openai-completions" | "anthropic-messages";

export type ModelCost = {
  /** USD per million tokens. */
  input: number;
  output: number;
  cacheRead?: number;
  cacheWrite?: number;
};

export type ProviderModel = {
  id: string;
  name?: string;
  contextWindow?: number;
  maxTokens?: number;
  reasoning?: boolean;
  /** Manual price override; otherwise the OpenRouter catalogue is used. */
  cost?: ModelCost;
};

export type PublicProvider = {
  id: string;
  label: string;
  type: ProviderType;
  baseUrl: string;
  enabled: boolean;
  models: ProviderModel[];
  hasKey: boolean;
  apiKeyPreview: string;
  /** Defaults applied to every model of this provider. */
  contextWindow?: number;
  maxTokens?: number;
  supportsImages?: boolean;
  /** false = do not send stream_options.include_usage (tokens unknown). */
  streamUsage?: boolean;
};

export type ChatModelOption = {
  provider: string;
  providerLabel: string;
  modelId: string;
  name: string;
  contextWindow?: number;
  reasoning?: boolean;
};

export type StorageStatus = { path: string; writable: boolean; error: string | null };

export async function fetchProviders(): Promise<{
  providers: PublicProvider[];
  storage: StorageStatus;
}> {
  const res = await fetch("/api/providers");
  if (!res.ok) throw new Error(await errorText(res));
  return (await res.json()) as { providers: PublicProvider[]; storage: StorageStatus };
}

export type ProviderInput = {
  id: string;
  label: string;
  type: ProviderType;
  baseUrl: string;
  /** Omit to keep the stored key. */
  apiKey?: string;
  models: ProviderModel[];
  contextWindow?: number;
  maxTokens?: number;
  supportsImages?: boolean;
  streamUsage?: boolean;
  enabled: boolean;
};

/** What the harness managed to publish into each container. */
export type Published = { target: string; path: string | null; providerCount: number; error: string | null };

export type SaveResult = { provider: PublicProvider; published: Published[] };

export async function saveProvider(input: ProviderInput): Promise<SaveResult> {
  const res = await fetch("/api/providers", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error(await errorText(res));
  return (await res.json()) as SaveResult;
}

export async function deleteProvider(id: string): Promise<Published[]> {
  const res = await fetch(`/api/providers/${encodeURIComponent(id)}`, { method: "DELETE" });
  if (!res.ok) throw new Error(await errorText(res));
  const data = (await res.json()) as { published?: Published[] };
  return data.published ?? [];
}

export type TestResult =
  | { ok: true; status: number; models: { id: string; name?: string }[] }
  | { ok: false; status?: number; message: string };

export async function testProvider(input: {
  id?: string;
  type: ProviderType;
  baseUrl: string;
  apiKey?: string;
}): Promise<TestResult> {
  const res = await fetch("/api/providers/test", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) return { ok: false, message: await errorText(res) };
  return (await res.json()) as TestResult;
}

async function errorText(res: Response): Promise<string> {
  const body = await res.json().catch(() => null);
  return body?.error?.message ?? `HTTP ${res.status}`;
}
