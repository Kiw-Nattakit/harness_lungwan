/**
 * Chat sessions — one long-lived `pi --mode rpc` process per target container.
 *
 * Why a server-side registry instead of one process per browser socket:
 *
 *   - Reloading the page, or a network blip, must NOT lose the conversation.
 *     A surviving process can answer `get_messages` and replay everything.
 *   - Two browser tabs on one target share one agent instead of racing.
 *
 * The process lives inside the target container (`docker exec`), so the AI,
 * its credentials, and the workspace stay exactly where they already are. This
 * module holds no model configuration (SPEC §4.1).
 *
 * Command and env come from server configuration only — never a request
 * (SECURITY G2). The container name must already have passed resolveTarget().
 */

import { Writable } from "node:stream";

import { docker, getContainerInfo } from "./docker.ts";
import { PiRpc } from "./pi-rpc.ts";
import { HttpError } from "./targets.ts";

export type ChatHandle = {
  rpc: PiRpc;
  /** Drop one viewer. Idle processes are reaped after CHAT_IDLE_MS. */
  release: () => void;
};

type Entry = {
  target: string;
  rpc: PiRpc;
  refs: number;
  lastUsed: number;
  /** Set once the exec stream has ended or been reaped. */
  dead: boolean;
};

const IDLE_MS = Number(process.env.CHAT_IDLE_MS ?? 15 * 60 * 1000);
const STDERR_KEEP = 4096;

const entries = new Map<string, Entry>();
const inflight = new Map<string, Promise<Entry>>();

/** `pi` argv for chat mode. Operator configuration, validated below. */
export function chatArgv(
  rawArgs = process.env.CHAT_PI_ARGS ?? "--mode rpc --session-id webchat",
  bin = process.env.PI_BIN ?? "pi",
): string[] {
  const args = rawArgs.split(/\s+/).filter(Boolean);
  // `--mode rpc` is what makes this a protocol endpoint at all. If the operator
  // overrides CHAT_PI_ARGS, make sure the flag survived.
  if (!args.includes("--mode")) args.push("--mode", "rpc");
  if (!bin || /\s/.test(bin)) throw new Error("PI_BIN must be a single executable name");
  return [bin, ...args];
}

export function chatConfig(): { argv: string[]; idleMs: number } {
  return { argv: chatArgv(), idleMs: IDLE_MS };
}

/**
 * Acquire (or spawn) the chat session for `target`. The caller MUST call
 * `release()` exactly once when its viewer goes away.
 */
export async function acquireChat(target: string): Promise<ChatHandle> {
  let entry = entries.get(target);

  if (!entry || entry.dead) {
    let pending = inflight.get(target);
    if (!pending) {
      pending = spawnChat(target);
      inflight.set(target, pending);
      void pending.finally(() => inflight.delete(target));
    }
    entry = await pending;
  }

  entry.refs += 1;
  entry.lastUsed = Date.now();
  const held = entry;
  let released = false;

  return {
    rpc: held.rpc,
    release: () => {
      if (released) return;
      released = true;
      held.refs = Math.max(0, held.refs - 1);
      held.lastUsed = Date.now();
    },
  };
}

/**
 * Drop a chat process so the next attach spawns a fresh `pi`.
 *
 * Required after the provider config changes: pi reads `models.json` at startup
 * and RPC mode has no reload command, so a running process keeps a stale model
 * catalog and every `set_model` for a newly added model fails with
 * "Model not found".
 */
export function resetChat(target: string): void {
  const entry = entries.get(target);
  entries.delete(target);
  inflight.delete(target);
  if (!entry || entry.dead) return;
  entry.dead = true;
  entry.rpc.dispose(new Error("provider config changed — restarting pi"));
}

export function resetChats(targets: string[]): void {
  for (const target of targets) resetChat(target);
}

/** Kill every chat process — used on server shutdown. */
export function shutdownChats(): void {
  for (const [name, entry] of entries) {
    entries.delete(name);
    entry.dead = true;
    entry.rpc.dispose(new Error("server shutting down"));
  }
}

async function spawnChat(target: string): Promise<Entry> {
  const info = await getContainerInfo(target).catch((err: unknown) => {
    throw new HttpError(
      503,
      "DOCKER_UNREACHABLE",
      `cannot inspect '${target}': ${err instanceof Error ? err.message : String(err)}`,
    );
  });

  if (!info.State?.Running) {
    throw new HttpError(409, "CONTAINER_NOT_RUNNING", `container '${target}' is not running`);
  }

  const { argv } = chatConfig();
  const workdir = containerWorkdir(info);
  const container = docker.getContainer(target);

  const exec = await container.exec({
    Cmd: argv,
    AttachStdin: true,
    AttachStdout: true,
    AttachStderr: true,
    // Tty:false is REQUIRED. A TTY would echo stdin back, translate LF to CRLF,
    // and apply line discipline to the protocol stream.
    Tty: false,
    ...(workdir ? { WorkingDir: workdir } : {}),
  });

  const stream = await exec.start({ hijack: true, stdin: true });

  const rpc = new PiRpc(stream);
  let stderrTail = "";

  const outSink = new Writable({
    write(chunk: Buffer, _enc, cb) {
      rpc.reader.push(chunk);
      cb();
    },
  });
  const errSink = new Writable({
    write(chunk: Buffer, _enc, cb) {
      const text = chunk.toString("utf8");
      stderrTail = (stderrTail + text).slice(-STDERR_KEEP);
      for (const line of text.split("\n")) {
        if (line.trim()) rpc.emit("stderr", line);
      }
      cb();
    },
  });

  // Tty:false means Docker multiplexes stdout/stderr into frames.
  container.modem.demuxStream(stream, outSink, errSink);

  const entry: Entry = { target, rpc, refs: 0, lastUsed: Date.now(), dead: false };

  const kill = (reason: Error | null) => {
    if (entry.dead) return;
    entry.dead = true;
    entries.delete(target);
    rpc.reader.flush();
    rpc.markExit(reason);
    try {
      stream.end();
    } catch {
      /* already gone */
    }
    try {
      stream.destroy();
    } catch {
      /* already gone */
    }
  };

  stream.on("end", () => kill(null));
  stream.on("close", () => kill(null));
  stream.on("error", (err: Error) => kill(err));

  entries.set(target, entry);

  // Prove the process actually speaks RPC before handing it to a viewer. A
  // missing `pi` binary otherwise looks like a silent, idle connection.
  try {
    await rpc.send({ type: "get_state" }, 30_000);
  } catch (err) {
    kill(err as Error);
    const detail = stderrTail.trim();
    throw new HttpError(
      500,
      "EXEC_FAILED",
      `pi --mode rpc did not answer in '${target}'${detail ? `: ${detail.slice(-300)}` : ""}`,
    );
  }

  // Reap the process once nobody is watching, so idle containers do not keep a
  // stray pi process alive forever.
  const reaper = setInterval(() => {
    if (entry.dead) {
      clearInterval(reaper);
      return;
    }
    if (entry.refs === 0 && Date.now() - entry.lastUsed > IDLE_MS) {
      clearInterval(reaper);
      kill(null);
    }
  }, Math.min(60_000, Math.max(5_000, Math.floor(IDLE_MS / 4))));
  reaper.unref?.();

  return entry;
}

/** The directory pi should run in: the container's own WORKDIR, else a mount. */
function containerWorkdir(info: {
  Config?: { WorkingDir?: string };
  Mounts?: { Destination?: string; Type?: string }[];
}): string | undefined {
  const workdir = info.Config?.WorkingDir;
  if (workdir && workdir !== "/") return workdir;
  const mount = info.Mounts?.find((m) => m.Type === "bind" && m.Destination);
  return mount?.Destination ?? undefined;
}
