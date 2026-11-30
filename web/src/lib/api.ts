export type Target = {
  name: string;
  running: boolean;
  image: string | null;
  workspace: string | null;
  inspectError: string | null;
};

export async function fetchTargets(): Promise<Target[]> {
  const res = await fetch("/api/targets");
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw new Error(body?.error?.message ?? `HTTP ${res.status}`);
  }
  const data = (await res.json()) as { targets: Target[] };
  return data.targets;
}

export type Health = { ok: boolean; docker: { reachable: boolean; version?: string } };

export async function fetchHealth(): Promise<Health> {
  const res = await fetch("/api/health");
  return (await res.json()) as Health;
}

export type Provisioned = {
  name: string;
  started: boolean;
  running: boolean;
  error: string | null;
};

export async function provision(): Promise<Provisioned[]> {
  const res = await fetch("/api/provision", { method: "POST" });
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw new Error(body?.error?.message ?? `HTTP ${res.status}`);
  }
  const data = (await res.json()) as { provisioned: Provisioned[] };
  return data.provisioned;
}
