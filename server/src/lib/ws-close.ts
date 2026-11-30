/**
 * Map a thrown error to a WebSocket close code.
 *
 * The chat route uses this so the browser can react to a rejection without
 * parsing a message: 4403 = not allowlisted, 4400 = malformed request,
 * 4404 = not found, 4500 = anything else.
 */

import { HttpError } from "./targets.ts";

export function closeCodeFor(err: unknown): number {
  if (err instanceof HttpError) {
    switch (err.code) {
      case "TARGET_NOT_ALLOWED":
      case "BAD_TARGET":
        return 4403;
      case "BAD_SESSION_NAME":
      case "BAD_PATH":
        return 4400;
      case "SESSION_NOT_FOUND":
      case "DIR_NOT_FOUND":
        return 4404;
      default:
        return 4500;
    }
  }
  return 4500;
}
