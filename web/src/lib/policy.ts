/**
 * Policy client — talks to /api/policy.
 *
 * Rules are short, always-active instructions injected into the running agent's
 * system prompt on every turn (docs/POLICY.md). Saving a rule does not restart
 * the chat unless the policy goes from "none" to "some" (or back).
 */

export type PolicyRule = {
  id: string;
  title: string;
  content: string;
  enabled: boolean;
  updatedAt: string;
};

export type PolicyStorage = { path: string; writable: boolean; error: string | null };

export type PolicyPublished = {
  target: string;
  path: string | null;
  ruleCount: number;
  error: string | null;
};

export type PolicyListing = {
  rules: PolicyRule[];
  storage: PolicyStorage;
  live: boolean;
  maxRules: number;
};

export async function fetchPolicy(): Promise<PolicyListing> {
  const res = await fetch("/api/policy");
  if (!res.ok) throw new Error(await errorText(res));
  return (await res.json()) as PolicyListing;
}

export async function savePolicy(input: {
  id?: string;
  title: string;
  content: string;
  enabled: boolean;
}): Promise<{ rule: PolicyRule; restart: boolean; published: PolicyPublished[] }> {
  const res = await fetch("/api/policy", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error(await errorText(res));
  return (await res.json()) as {
    rule: PolicyRule;
    restart: boolean;
    published: PolicyPublished[];
  };
}

export async function deletePolicy(
  id: string,
): Promise<{ restart: boolean; published: PolicyPublished[] }> {
  const res = await fetch(`/api/policy/${encodeURIComponent(id)}`, { method: "DELETE" });
  if (!res.ok) throw new Error(await errorText(res));
  return (await res.json()) as { restart: boolean; published: PolicyPublished[] };
}

export async function syncPolicy(): Promise<PolicyPublished[]> {
  const res = await fetch("/api/policy/sync", { method: "POST" });
  if (!res.ok) throw new Error(await errorText(res));
  const data = (await res.json()) as { published?: PolicyPublished[] };
  return data.published ?? [];
}

async function errorText(res: Response): Promise<string> {
  const body = await res.json().catch(() => null);
  return body?.error?.message ?? `HTTP ${res.status}`;
}
