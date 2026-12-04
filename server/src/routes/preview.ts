/**
 * Preview proxy — pass a request through to a port inside an allowlisted
 * container (docs/PREVIEW.md).
 *
 * Security posture:
 *   - the target must be in the allowlist (env ∪ managed workspaces); a Host
 *     header or path segment is never used to build a Docker query directly
 *   - the upstream address is the container's **own IP** on a Docker network,
 *     so this cannot be pointed at an unrelated host (no generic SSRF proxy)
 *   - only plain http is spoken; the port is a number, not a URL
 *   - `PREVIEW=0` turns the whole feature off
 */

import type { Context, Hono } from "hono";
import net from "node:net";

import { authEnabled } from "../lib/auth.ts";
import { getContainerInfo } from "../lib/docker.ts";
import {
  forwardRequestHeaders,
  forwardResponseHeaders,
  injectPreviewBase,
  parsePreviewHost,
  parsePreviewPath,
  PREVIEW_PREFIX,
  previewDomain,
  previewEnabled,
  rewriteLocation,
  type PreviewTarget,
} from "../lib/preview.ts";

const UPSTREAM_TIMEOUT_MS = 5 * 60 * 1000;
const MAX_HTML_BYTES = 8 * 1024 * 1024;

/** Network preference: the one the console itself is on. */
function preferredNetwork(): string | null {
  return process.env.WORKSPACE_NETWORK?.trim() || "harness-net";
}

async function resolveUpstream(target: string, port: number): Promise<{ ip: string }> {
  const info = await getContainerInfo(target);
  if (!info.State?.Running) throw new Error(`'${target}' is not running`);

  const networks = (info.NetworkSettings?.Networks ?? {}) as Record<
    string,
    { IPAddress?: string }
  >;
  const preferred = preferredNetwork();
  const ordered = [
    ...(preferred && networks[preferred] ? [networks[preferred]] : []),
    ...Object.values(networks),
  ];
  const ip = ordered.map((entry) => entry?.IPAddress).find((value): value is string => Boolean(value));
  if (!ip) throw new Error(`'${target}' has no IP on a Docker network`);
  return { ip };
}

/** Proxy one HTTP request through to `target:port`. */
async function proxyHttp(
  c: Context,
  { target, port, rest, hostHeader }: PreviewTarget & { rest: string; hostHeader?: string },
): Promise<Response> {
  const url = new URL(c.req.url);
  const { ip } = await resolveUpstream(target, port);

  const init: RequestInit = {
    method: c.req.method,
    headers: forwardRequestHeaders(c.req.raw.headers, hostHeader),
    redirect: "manual",
    signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
  };
  if (c.req.method !== "GET" && c.req.method !== "HEAD") {
    init.body = await c.req.arrayBuffer();
  }

  const upstream = await fetch(`http://${ip}:${port}${rest}${url.search}`, init);
  const headers = forwardResponseHeaders(upstream.headers);

  const location = headers.get("location");
  if (location) headers.set("location", rewriteLocation(location, target, port));

  const contentType = headers.get("content-type") ?? "";
  if (contentType.includes("text/html") && !headers.get("content-encoding")) {
    const text = await upstream.text();
    if (text.length <= MAX_HTML_BYTES) {
      headers.delete("content-type");
      headers.set("content-type", "text/html; charset=utf-8");
      return new Response(injectPreviewBase(text, target, port), {
        status: upstream.status,
        headers,
      });
    }
    return new Response(text, { status: upstream.status, headers });
  }

  return new Response(upstream.body, { status: upstream.status, headers });
}

function fail(c: Context, err: unknown): Response {
  const message = err instanceof Error ? err.message : String(err);
  return c.json({ error: { code: "PREVIEW_FAILED", message } }, 502);
}

export function registerPreviewRoutes(app: Hono, allowlist: string[]): void {
  /**
   * Host mode. Registered first so it runs before any API route: a request to
   * `harness-ws-demo-3000.localhost:2001/…` must never reach `/api/*`.
   */
  app.use("*", async (c, next) => {
    if (!previewEnabled()) return next();
    const parsed = parsePreviewHost(c.req.header("host"), previewDomain());
    if (!parsed) return next();
    // Cookies are host-scoped: a `demo-3000.localhost` request would not carry
    // the console session, so Host mode is refused while auth is enabled.
    if (authEnabled()) {
      return c.json(
        {
          error: {
            code: "PREVIEW_HOST_AUTH",
            message:
              "Host-mode preview cannot authenticate across subdomains — use path mode (/preview/<container>/<port>/)",
          },
        },
        403,
      );
    }
    if (!allowlist.includes(parsed.target)) {
      return c.json(
        { error: { code: "TARGET_NOT_ALLOWED", message: `'${parsed.target}' is not a target` } },
        403,
      );
    }
    const url = new URL(c.req.url);
    try {
      return await proxyHttp(c, {
        ...parsed,
        rest: url.pathname,
        hostHeader: c.req.header("host"),
      });
    } catch (err) {
      return fail(c, err);
    }
  });

  /** Path mode — works through any proxy, at the cost of HTML rewriting. */
  app.all(`${PREVIEW_PREFIX}:target/:port/*`, async (c) => {
    if (!previewEnabled()) return c.notFound();
    const parsed = parsePreviewPath(new URL(c.req.url).pathname);
    if (!parsed) return c.notFound();
    if (!allowlist.includes(parsed.target)) {
      return c.json(
        { error: { code: "TARGET_NOT_ALLOWED", message: `'${parsed.target}' is not a target` } },
        403,
      );
    }
    try {
      return await proxyHttp(c, { target: parsed.target, port: parsed.port, rest: parsed.rest });
    } catch (err) {
      return fail(c, err);
    }
  });
}

/**
 * WebSocket upgrade for Host mode: raw TCP passthrough, so HMR/dev sockets keep
 * working. Path mode does not proxy upgrades (documented limit).
 */
export async function pipePreviewUpgrade(
  req: import("node:http").IncomingMessage,
  socket: import("node:stream").Duplex,
  head: Buffer,
  allowlist: string[],
): Promise<boolean> {
  if (!previewEnabled()) return false;
  const parsed = parsePreviewHost(req.headers.host, previewDomain());
  if (!parsed || !allowlist.includes(parsed.target)) return false;

  let ip: string;
  try {
    ({ ip } = await resolveUpstream(parsed.target, parsed.port));
  } catch {
    socket.destroy();
    return true;
  }

  const target = net.connect(parsed.port, ip, () => {
    // Replay the original request line + headers verbatim; the app sees the
    // same Host it would have seen through the console.
    target.write(`${req.method} ${req.url} HTTP/1.1\r\n`);
    for (const [key, value] of Object.entries(req.headers)) {
      if (value === undefined) continue;
      if (Array.isArray(value)) for (const item of value) target.write(`${key}: ${item}\r\n`);
      else target.write(`${key}: ${value}\r\n`);
    }
    target.write("\r\n");
    if (head.length > 0) target.write(head);

    socket.pipe(target);
    target.pipe(socket);
  });

  target.on("error", () => socket.destroy());
  socket.on("error", () => target.destroy());
  return true;
}
