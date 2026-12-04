/**
 * dockerode wrapper. Talks ONLY to DOCKER_HOST (the proxy) — never the unix
 * socket (SECURITY G5).
 *
 * Callers must pass a name that has already been through resolveTarget().
 */

import Docker from "dockerode";
import { Writable } from "node:stream";

const socketPath = process.env.DOCKER_HOST ?? "";

export const docker = socketPath.startsWith("/")
  ? // Refuse the unix socket: it would bypass the proxy and grant host root.
    (() => {
      throw new Error(
        "DOCKER_HOST points at a unix socket. This defeats docker-proxy. " +
          "Set DOCKER_HOST=tcp://docker-proxy:2375 (see docs/SECURITY.md G5).",
      );
    })()
  : new Docker({ host: hostOf(socketPath), port: portOf(socketPath) });

function hostOf(dockerHost: string): string {
  try {
    return new URL(dockerHost).hostname;
  } catch {
    return "docker-proxy";
  }
}

function portOf(dockerHost: string): number {
  try {
    const u = new URL(dockerHost);
    return Number(u.port || 2375);
  } catch {
    return 2375;
  }
}

export async function getContainerInfo(name: string) {
  return docker.getContainer(name).inspect();
}

/** Start a stopped container (POST /containers/{id}/start — needs ALLOW_START=1). */
export async function startContainer(name: string): Promise<void> {
  await docker.getContainer(name).start();
}

/** Poll until the container reports State.Running, or throw after timeout. */
export async function waitForRunning(name: string, timeoutMs = 30000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const info = await getContainerInfo(name);
    if (info.State?.Running) return;
    if (Date.now() >= deadline) {
      throw new Error(`container '${name}' did not start within ${timeoutMs}ms`);
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
}

/**
 * Run a short command and capture stdout (`ls`, `cat`, `mkdir`, `sh -c <constant>`).
 * Non-zero exit rejects with the stderr text.
 */
export async function execCapture(name: string, argv: string[]): Promise<string> {
  const container = docker.getContainer(name);
  const exec = await container.exec({
    Cmd: argv,
    AttachStdout: true,
    AttachStderr: true,
    Tty: false,
  });

  const stream = await exec.start({ hijack: true, stdin: false });
  return await new Promise<string>((resolve, reject) => {
    let stdout = "";
    let stderr = "";
    // Docker multiplexes stdout/stderr into frames when Tty: false, so the two
    // sinks only need `write`. demuxStream's type wants WritableStream, hence
    // the cast through unknown.
    const outSink = new Writable({
      write(chunk: Buffer, _enc, cb) {
        stdout += chunk.toString("utf8");
        cb();
      },
    });
    const errSink = new Writable({
      write(chunk: Buffer, _enc, cb) {
        stderr += chunk.toString("utf8");
        cb();
      },
    });
    container.modem.demuxStream(stream, outSink, errSink);

    stream.on("end", async () => {
      try {
        const info = await exec.inspect();
        if (info.ExitCode === 0) resolve(stdout);
        else reject(new Error(stderr.trim() || `exit ${info.ExitCode}`));
      } catch (err) {
        reject(err as Error);
      }
    });
    stream.on("error", (err: Error) => reject(err));
  });
}

/**
 * Write a file inside the container without a shell.
 *
 * `Cmd` is a constant argv (`tee <path>`); the payload travels on stdin. The
 * path is always derived server-side from the container's own agent directory —
 * it never comes from a request (SECURITY G2).
 */
export async function execWriteFile(
  name: string,
  path: string,
  content: string | Buffer,
): Promise<void> {
  const container = docker.getContainer(name);
  const exec = await container.exec({
    Cmd: ["tee", path],
    AttachStdin: true,
    AttachStdout: true,
    AttachStderr: true,
    Tty: false,
  });

  const stream = await exec.start({ hijack: true, stdin: true });
  let stderr = "";
  const sink = new Writable({
    write(chunk: Buffer, _enc, cb) {
      cb();
    },
  });
  const errSink = new Writable({
    write(chunk: Buffer, _enc, cb) {
      stderr += chunk.toString("utf8");
      cb();
    },
  });
  // `tee` echoes stdin to stdout, so both sinks must be drained or the exec
  // stalls once the socket buffer fills.
  container.modem.demuxStream(stream, sink, errSink);

  await new Promise<void>((resolve, reject) => {
    stream.on("end", resolve);
    stream.on("close", resolve);
    stream.on("error", reject);
    stream.write(content);
    stream.end();
  });

  const info = await exec.inspect();
  if (info.ExitCode !== 0) {
    throw new Error(stderr.trim() || `write ${path} exited ${info.ExitCode}`);
  }
}

// ── Managed workspaces (create/remove/stop) ────────────────────────────
//
// The only mutating container calls in the whole harness. Everything is built
// here from server-side values: the caller passes a validated name plus numbers,
// and the HostConfig below is never influenced by request input
// (docs/SECURITY.md §2.5, docs/WORKSPACES.md).

export type WorkspaceContainerSpec = {
  /** Already `harness-ws-<name>`. */
  container: string;
  image: string;
  volume: string;
  cpus: number;
  memoryMb: number;
  pidsLimit: number;
  /** Docker network the workspace joins (the one `harness-web` is on). */
  network: string;
};

export async function createWorkspaceContainer(spec: WorkspaceContainerSpec): Promise<void> {
  const memoryBytes = Math.trunc(spec.memoryMb) * 1024 * 1024;
  await docker.createContainer({
    name: spec.container,
    Image: spec.image,
    WorkingDir: "/workspace",
    Tty: false,
    Hostname: spec.container,
    HostConfig: {
      // A fresh named volume per workspace; Docker creates it on first use.
      Binds: [`${spec.volume}:/workspace`],
      Memory: memoryBytes,
      MemorySwap: memoryBytes,
      NanoCpus: Math.round(spec.cpus * 1e9),
      PidsLimit: spec.pidsLimit,
      CapDrop: ["ALL"],
      SecurityOpt: ["no-new-privileges"],
      Privileged: false,
      NetworkMode: spec.network,
      RestartPolicy: { Name: "unless-stopped" },
      AutoRemove: false,
    },
  });
  await docker.getContainer(spec.container).start();
}

export async function stopContainer(name: string, timeoutSec = 10): Promise<void> {
  await docker.getContainer(name).stop({ t: timeoutSec });
}

export async function removeContainer(name: string): Promise<void> {
  await docker.getContainer(name).remove({ force: true });
}

export async function removeVolume(name: string): Promise<void> {
  await docker.getVolume(name).remove();
}

/** Is a container with this name present on the daemon? */
export async function containerExists(name: string): Promise<boolean> {
  try {
    await getContainerInfo(name);
    return true;
  } catch {
    return false;
  }
}
