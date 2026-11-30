/**
 * Container workspace helpers.
 *
 * Everything here resolves paths **inside** a container, relative to that
 * container's own workspace directory. Two rules hold throughout:
 *
 *   1. A path arriving from a request is only ever a *relative* path; it is
 *      normalised and rejected if it escapes the workspace root.
 *   2. The absolute workspace root comes from the container's own config
 *      (WORKDIR / first bind mount), never from the request.
 */

import { execCapture, execWriteFile, getContainerInfo } from "./docker.ts";
import { joinPath, safeRelative, sanitizeFilename } from "./paths.ts";
import { HttpError } from "./targets.ts";

export { joinPath, safeRelative, sanitizeFilename };

/** Directory inside the container where uploaded attachments are staged. */
export const UPLOAD_DIR = "/tmp/harness-uploads";

export type Entry = { name: string; type: "dir" | "file"; size: number | null };

/** The container's working directory, used as the browse root. */
export async function workspaceRoot(target: string): Promise<string> {
  const info = await getContainerInfo(target);
  const workdir = info.Config?.WorkingDir;
  if (workdir && workdir !== "/") return workdir.replace(/\/+$/, "");
  const mount = info.Mounts?.find((m) => m.Type === "bind" && m.Destination);
  if (mount?.Destination) return mount.Destination.replace(/\/+$/, "");
  return "/";
}

/**
 * List one directory inside the container.
 *
 * `ls -1ap` gives one name per line with a trailing `/` on directories, which is
 * parsed here rather than in the UI. No shell is involved.
 */
export async function listDirectory(target: string, relRaw: string | undefined) {
  const rel = safeRelative(relRaw);
  const root = await workspaceRoot(target);
  const dir = joinPath(root, rel);

  let output: string;
  try {
    output = await execCapture(target, ["ls", "-1ap", "--", dir]);
  } catch (err) {
    throw new HttpError(
      404,
      "DIR_NOT_FOUND",
      `cannot list '${rel || "."}' in '${target}': ${err instanceof Error ? err.message : "error"}`,
    );
  }

  const entries: Entry[] = [];
  for (const line of output.split("\n")) {
    const name = line.trim();
    if (!name || name === "./" || name === "../") continue;
    const isDir = name.endsWith("/");
    const clean = isDir ? name.slice(0, -1) : name;
    if (!clean) continue;
    entries.push({ name: clean, type: isDir ? "dir" : "file", size: null });
  }

  // Directories first, then case-insensitive alphabetical.
  entries.sort((a, b) => {
    if (a.type !== b.type) return a.type === "dir" ? -1 : 1;
    return a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
  });

  const segments = rel ? rel.split("/") : [];
  return {
    root,
    path: rel,
    parent: segments.length > 0 ? segments.slice(0, -1).join("/") : null,
    entries,
  };
}

/**
 * Stage an uploaded file inside the container and return the path the agent can
 * read. Batches are numbered so two uploads with the same name never clash.
 */
export async function stageUpload(
  target: string,
  filename: string,
  data: Buffer,
): Promise<{ path: string; bytes: number; name: string }> {
  const name = `${Date.now().toString(36)}-${sanitizeFilename(filename)}`;
  const path = `${UPLOAD_DIR}/${name}`;

  try {
    await execCapture(target, ["mkdir", "-p", UPLOAD_DIR]);
    await execWriteFile(target, path, data);
  } catch (err) {
    throw new HttpError(
      500,
      "UPLOAD_FAILED",
      `cannot write into '${target}': ${err instanceof Error ? err.message : "error"}`,
    );
  }

  return { path, bytes: data.length, name };
}
