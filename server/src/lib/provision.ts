/**
 * Auto-provisioning — make sure each allowlisted container is running.
 *
 * Historically this also created a tmux session running the `pi` TUI. The web
 * console now only offers chat (its own `pi --mode rpc` process), so the tmux
 * step is gone: no tmux needs to exist in the target image, and no TUI process
 * is spawned behind the operator's back.
 *
 * Still deliberately narrow: it starts containers, never creates or removes
 * them, never builds images, and never touches the host filesystem. Names come
 * from the TARGET_CONTAINERS allowlist only (SECURITY G1).
 */

import { getContainerInfo, startContainer, waitForRunning } from "./docker.ts";
import { parseAllowlist } from "./targets.ts";

export type ProvisionResult = {
  name: string;
  /** true if the container was stopped and we started it. */
  started: boolean;
  /** true if the container is running now (post-provision). */
  running: boolean;
  error: string | null;
};

export async function provisionTarget(name: string): Promise<ProvisionResult> {
  const result: ProvisionResult = {
    name,
    started: false,
    running: false,
    error: null,
  };

  try {
    let info = await getContainerInfo(name);

    if (!info.State?.Running) {
      await startContainer(name);
      result.started = true;
      await waitForRunning(name);
      info = await getContainerInfo(name);
    }
    result.running = Boolean(info.State?.Running);
  } catch (err) {
    result.error = err instanceof Error ? err.message : String(err);
  }

  return result;
}

export async function provisionTargets(allowlistRaw: string | undefined): Promise<ProvisionResult[]> {
  const names = parseAllowlist(allowlistRaw);
  return Promise.all(names.map((n) => provisionTarget(n)));
}
