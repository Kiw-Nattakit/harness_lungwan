/**
 * Push the harness's provider configuration into each target container as
 * `models.json`.
 *
 * What lands inside the container contains **no secrets**: the `apiKey` is the
 * per-target placeholder token and `baseUrl` points back at the harness proxy.
 * See docs/AI-PROXY.md.
 *
 * The target's own `models.json` is preserved: providers whose key starts with
 * `hx-` are ours and get replaced, everything else is carried through
 * untouched, and a `.harness-backup` copy is made on first write.
 */

import { readFileSync } from "node:fs";

import { execCapture, execWriteFile } from "./docker.ts";
import { resolveAgentDir } from "./agent-dir.ts";
import { priceForModel, readCatalogue } from "./pricing.ts";
import {
  ensureToken,
  listProviders,
  mergeModelsJson,
  renderPiModels,
} from "./providers.ts";

export { mergeModelsJson };

export type SyncResult = {
  target: string;
  path: string | null;
  providerCount: number;
  error: string | null;
};

const BACKUP_SUFFIX = ".harness-backup";
/** Shipped alongside models.json; gates mutating git commands behind approval. */
const GUARD_ASSET = new URL("../../assets/harness-git-guard.js", import.meta.url);
const GUARD_FILENAME = "harness-git-guard.js";

/** Write the current provider config into one container. */
export async function syncModelsToTarget(target: string): Promise<SyncResult> {
  const providers = listProviders().filter((p) => p.enabled && p.models.length > 0);
  const result: SyncResult = { target, path: null, providerCount: providers.length, error: null };

  if (providers.length === 0) {
    // Nothing to publish. Leave any previous file alone rather than silently
    // breaking a container that is mid-chat.
    return result;
  }

  try {
    const agentDir = await resolveAgentDir(target);
    const path = `${agentDir}/models.json`;
    result.path = path;

    let existingRaw: string | null = null;
    try {
      existingRaw = await execCapture(target, ["cat", path]);
    } catch {
      existingRaw = null; // no file yet — normal
    }

    let existing: unknown = undefined;
    if (existingRaw && existingRaw.trim()) {
      try {
        existing = JSON.parse(existingRaw);
      } catch {
        throw new Error(`${path} exists but is not valid JSON — refusing to overwrite it`);
      }
    }

    const token = ensureToken(target);
    // The same catalogue the usage report prices with, so pi's footer agrees.
    // PI_MODELS_COST=0 keeps `cost` out of models.json for an older pi build
    // inside the container that does not know the field.
    const catalogue = readCatalogue();
    const withCost = process.env.PI_MODELS_COST !== "0";
    const rendered = renderPiModels(
      providers,
      token,
      withCost
        ? (model, provider) => priceForModel(catalogue, model.id, provider)?.price ?? null
        : () => null,
    );
    const merged = mergeModelsJson(existing, rendered.providers);

    await execCapture(target, ["mkdir", "-p", agentDir]);
    if (existingRaw !== null) {
      // One-time safety copy, never overwritten.
      await execCapture(target, ["cp", "-n", path, `${path}${BACKUP_SUFFIX}`]).catch(() => {
        /* cp -n exits non-zero on some images when the target exists */
      });
    }

    await execWriteFile(target, path, `${JSON.stringify(merged, null, 2)}\n`);
    await installGitGuard(target, agentDir);
  } catch (err) {
    result.error = err instanceof Error ? err.message : String(err);
  }

  return result;
}

/**
 * Install the git-approval extension next to models.json.
 *
 * pi auto-discovers `<agentDir>/extensions/*.js`, so the guard applies to the
 * chat process without touching the image or the repository. Failure here is not
 * fatal: the chat still works, it is just unguarded — so it is reported.
 */
async function installGitGuard(target: string, agentDir: string): Promise<void> {
  if (process.env.GIT_GUARD === "0") return;
  const source = readFileSync(GUARD_ASSET, "utf8");
  const dir = `${agentDir}/extensions`;
  await execCapture(target, ["mkdir", "-p", dir]);
  await execWriteFile(target, `${dir}/${GUARD_FILENAME}`, source);
}

export async function syncModelsToAll(targets: string[]): Promise<SyncResult[]> {
  return Promise.all(targets.map((t) => syncModelsToTarget(t)));
}
