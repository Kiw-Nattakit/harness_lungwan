/**
 * Preview routing — serve a dev server running inside a target container
 * through the console, without publishing any port (docs/PREVIEW.md).
 *
 * Two addressings, both handled by this process:
 *
 *   Host mode  http://<container>-<port>.<PREVIEW_DOMAIN>:2001/
 *              Zero rewriting, so apps that use absolute paths and HMR
 *              websockets work unchanged. `*.localhost` resolves to loopback on
 *              every modern browser, which is why it is the default suffix and
 *              why it survives an SSH tunnel.
 *
 *   Path mode  http://<console>/preview/<container>/<port>/…
 *              Works everywhere (Tailscale, public host), at the cost of
 *              rewriting HTML and redirects — see the limits in the doc.
 *
 * Pure module: parsing and rewriting are unit-testable without a container.
 */

export type PreviewTarget = { target: string; port: number };

/** `PREVIEW_DOMAIN` (default `localhost`). Must be a bare host suffix. */
export function previewDomain(): string {
  const raw = process.env.PREVIEW_DOMAIN?.trim().toLowerCase() || "localhost";
  return raw.replace(/^\.+/, "").replace(/\/+$/, "");
}

export function previewEnabled(): boolean {
  return process.env.PREVIEW !== "0";
}

export const PREVIEW_PREFIX = "/preview/";

/** Container names in the allowlist are slug-like; ports are 1–65535. */
function validPort(value: number): boolean {
  return Number.isInteger(value) && value >= 1 && value <= 65535;
}

/**
 * `harness-ws-demo-3000.localhost:2001` → `{ target: "harness-ws-demo", port: 3000 }`
 *
 * The port is the last hyphen-separated label, so a name that itself contains
 * hyphens still works.
 */
export function parsePreviewHost(
  hostHeader: string | undefined,
  domain = previewDomain(),
): PreviewTarget | null {
  if (!hostHeader) return null;
  const host = hostHeader.split(":")[0]?.trim().toLowerCase() ?? "";
  if (!host.endsWith(`.${domain}`)) return null;

  const label = host.slice(0, host.length - domain.length - 1);
  const match = /^(.+)-(\d{1,5})$/.exec(label);
  if (!match) return null;
  const port = Number(match[2]);
  if (!validPort(port)) return null;
  return { target: match[1]!, port };
}

/** `/preview/harness-ws-demo/3000/assets/app.js` → target, port, rest */
export function parsePreviewPath(
  pathname: string,
): (PreviewTarget & { rest: string; search: string }) | null {
  if (!pathname.startsWith(PREVIEW_PREFIX)) return null;
  const rest = pathname.slice(PREVIEW_PREFIX.length);
  const match = /^([a-z0-9][a-z0-9-]*)\/(\d{1,5})(\/.*)?$/.exec(rest);
  if (!match) return null;
  const port = Number(match[2]);
  if (!validPort(port)) return null;
  return { target: match[1]!, port, rest: match[3] ?? "/", search: "" };
}

/** Prefix a response's Location so a redirect stays inside the preview. */
export function rewriteLocation(location: string, target: string, port: number): string {
  if (!location.startsWith("/") || location.startsWith("//")) return location;
  if (location.startsWith(PREVIEW_PREFIX)) return location;
  return `${PREVIEW_PREFIX}${target}/${port}${location}`;
}

/**
 * Make an HTML document resolvable under `/preview/<target>/<port>/`.
 *
 * `<base>` fixes relative URLs; absolute ones (`/assets/app.js`, `/api/…`) need
 * the attribute rewrite below. CSS `url(/…)` inside stylesheets is not touched —
 * that is the documented limit of path mode.
 */
export function injectPreviewBase(
  html: string,
  target: string,
  port: number,
): string {
  const base = `${PREVIEW_PREFIX}${target}/${port}/`;
  const alreadyPrefixed = base.slice(1); // "preview/<target>/<port>/"

  // Rewrite absolute attributes FIRST: the <base> tag inserted afterwards has an
  // absolute href too, and must not be rewritten a second time.
  const rewritten = html.replace(
    /\b(src|href|action)=(["'])\/(?!\/)([^"']*)\2/gi,
    (all, attr: string, quote: string, rest: string) =>
      rest.startsWith(alreadyPrefixed) ? all : `${attr}=${quote}${base}${rest}${quote}`,
  );

  return /<head[^>]*>/i.test(rewritten)
    ? rewritten.replace(/<head([^>]*)>/i, `<head$1><base href="${base}">`)
    : `<base href="${base}">${rewritten}`;
}

/** Request headers that must not be forwarded to the app. */
const HOP_BY_HOP = new Set([
  "host",
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "content-length",
  "accept-encoding",
]);

/** Response headers that would lie after fetch() decoded the body. */
const DROP_RESPONSE = new Set([
  "content-encoding",
  "content-length",
  "transfer-encoding",
  "connection",
  "keep-alive",
]);

export function forwardRequestHeaders(incoming: Headers, hostHeader?: string): Headers {
  const out = new Headers();
  for (const [key, value] of incoming) {
    if (HOP_BY_HOP.has(key.toLowerCase())) continue;
    out.set(key, value);
  }
  // The app sees its own host, not the console's, so absolute links it builds
  // point at the preview origin.
  if (hostHeader) out.set("host", hostHeader);
  return out;
}

export function forwardResponseHeaders(incoming: Headers): Headers {
  const out = new Headers();
  for (const [key, value] of incoming) {
    if (DROP_RESPONSE.has(key.toLowerCase())) continue;
    out.set(key, value);
  }
  return out;
}
