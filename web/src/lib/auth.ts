/**
 * Console auth client — `/api/auth/*` (docs/AUTH.md).
 *
 * When the server has no `HARNESS_TOKEN`, `required` is false and nothing is
 * asked for. Otherwise the login form posts the token once and the server sets an
 * HttpOnly cookie that also authenticates the chat WebSocket.
 */

export type AuthState = {
  required: boolean;
  authenticated: boolean;
};

export async function fetchAuth(): Promise<AuthState> {
  const res = await fetch("/api/auth/me");
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const body = (await res.json()) as AuthState;
  return { required: Boolean(body.required), authenticated: Boolean(body.authenticated) };
}

export async function login(token: string): Promise<void> {
  const res = await fetch("/api/auth/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ token }),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw new Error(body?.error?.message ?? `HTTP ${res.status}`);
  }
}

export async function logout(): Promise<void> {
  await fetch("/api/auth/logout", { method: "POST" });
}
