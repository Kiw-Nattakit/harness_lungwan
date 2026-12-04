/** Types for the container-side guard asset (plain JS, loaded by pi). */

export type RequiredKnowledge = { id: string; title: string; path: string };
export type GuardManifest = { files: RequiredKnowledge[]; blockTools: string[] };

export function loadManifest(url?: URL): GuardManifest;
export function normalizePath(raw: unknown, cwd?: string): string;
export function pendingReads(
  required: unknown,
  read: Set<string> | string[] | null | undefined,
): RequiredKnowledge[];
export function shouldBlock(toolName: unknown, blockTools: unknown, pending: unknown): boolean;
export function pathsToMarkRead(
  event: unknown,
  required: unknown,
  workspace?: string,
): string[];
export function requirementMessage(pending: unknown): string;
export const MAX_BLOCKED_REPORTS: number;

export default function knowledgeGuard(pi: unknown): void;
