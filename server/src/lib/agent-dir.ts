/**
 * The target container's pi agent directory (`~/.pi/agent` by default).
 *
 * Both models.json and the knowledge base live there, so the resolution rule is
 * shared. The command is a constant string — nothing from a request is
 * interpolated into it (SECURITY G2).
 */

import { execCapture } from "./docker.ts";

export async function resolveAgentDir(target: string): Promise<string> {
  const out = await execCapture(target, [
    "sh",
    "-c",
    'printf %s "${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}"',
  ]);
  const dir = out.trim();
  if (!dir.startsWith("/") || dir.includes("\n")) {
    throw new Error(`could not resolve pi agent dir in '${target}'`);
  }
  return dir.replace(/\/+$/, "");
}
