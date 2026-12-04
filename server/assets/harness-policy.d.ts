/** Types for the container-side live-policy extension (plain JS, loaded by pi). */

export function policyPath(): string;
export function readPolicyFile(path?: string): string;
export function wrapPolicy(text: string): string;
export const SECTION: string;
export default function policyExtension(pi: unknown): void;
