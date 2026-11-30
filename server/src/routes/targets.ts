/**
 * REST: GET /api/targets — list allowlisted containers.
 *
 * Every container name comes from the allowlist (SECURITY G1); request input is
 * never used to build a Docker query here.
 *
 * No tmux discovery: the console is chat-only, and the chat process runs
 * `pi --mode rpc` directly, so a target image needs neither tmux nor a TUI.
 */

import { parseAllowlist } from "../lib/targets.ts";
import { getContainerInfo } from "../lib/docker.ts";

export type TargetView = {
  name: string;
  running: boolean;
  image: string | null;
  workspace: string | null;
  inspectError: string | null;
};

/** `/home/sandboxuser/workspace` → first bind mount or working dir, display only. */
function describeWorkspace(info: {
  Config?: { WorkingDir?: string };
  Mounts?: { Destination?: string; Type?: string }[];
}): string | null {
  const dest = info.Config?.WorkingDir;
  if (dest && dest !== "/") return dest;
  const mount = info.Mounts?.find((m) => m.Destination);
  return mount?.Destination ?? null;
}

export async function listTargets(allowlistRaw: string | undefined): Promise<TargetView[]> {
  const names = parseAllowlist(allowlistRaw);
  const results = await Promise.all(
    names.map(async (name): Promise<TargetView> => {
      const base: TargetView = {
        name,
        running: false,
        image: null,
        workspace: null,
        inspectError: null,
      };

      let info: Awaited<ReturnType<typeof getContainerInfo>>;
      try {
        info = await getContainerInfo(name);
      } catch (err) {
        // A typo in TARGET_CONTAINERS surfaces here instead of vanishing.
        return { ...base, inspectError: (err as Error).message };
      }

      base.running = Boolean(info.State?.Running);
      base.image = info.Config?.Image ?? null;
      base.workspace = describeWorkspace(info);

      return base;
    }),
  );

  return results;
}
