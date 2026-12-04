/**
 * harness-policy — a pi extension that injects the operator's live policy into
 * the system prompt on **every turn**.
 *
 * The harness writes `<agentDir>/harness-policy.md` whenever a rule changes. This
 * extension reads that file before each run (mtime-cached), so a rule edited in
 * the web console reaches the AI already running inside the container on its
 * next message — no restart, no lost context.
 *
 * Why a section and not a plain append: pi diffs `systemPromptOptions.sections`
 * against what the model already received and patches only what changed, so an
 * unchanged policy costs nothing extra and an edited one costs one cache miss.
 *
 * Plain JavaScript with node built-ins only, so it loads wherever pi lives.
 */

import { readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** `<agentDir>/extensions/harness-policy.js` → `<agentDir>/harness-policy.md` */
const DEFAULT_PATH = fileURLToPath(new URL("../harness-policy.md", import.meta.url));

/** Section tag pi wraps the text in; stable so the prompt diff stays tiny. */
const SECTION = "operator_policy";

export function policyPath() {
  const override = process.env.HARNESS_POLICY_FILE;
  if (typeof override === "string" && override.startsWith("/")) return override;
  return DEFAULT_PATH;
}

let cache = { path: "", mtimeMs: -1, text: "" };

/** Current policy text, or "" when there is none. Never throws. */
export function readPolicyFile(path = policyPath()) {
  try {
    const stat = statSync(path);
    if (cache.path !== path || cache.mtimeMs !== stat.mtimeMs) {
      cache = { path, mtimeMs: stat.mtimeMs, text: readFileSync(path, "utf8") };
    }
    return cache.text.trim();
  } catch {
    return "";
  }
}

/** Fallback wrapper for a pi build without `systemPromptOptions`. */
export function wrapPolicy(text) {
  return `<${SECTION}>\n${text}\n</${SECTION}>`;
}

export default function policyExtension(pi) {
  pi.on("before_agent_start", async (event) => {
    const text = readPolicyFile();
    if (!text) return;

    const options = event && event.systemPromptOptions;
    if (options && typeof options === "object") {
      // Mutating the collection in place is the supported way; pi diffs it.
      if (!options.sections || typeof options.sections !== "object") options.sections = {};
      options.sections[SECTION] = text;
      return;
    }

    // Older pi: append to the prompt for this run. The text is stable between
    // edits, so provider prompt caching is unaffected until the policy changes.
    const current = typeof event?.systemPrompt === "string" ? event.systemPrompt : "";
    return { systemPrompt: current ? `${current}\n\n${wrapPolicy(text)}` : wrapPolicy(text) };
  });
}

// Exported for the harness's own tests; harmless inside pi.
export { SECTION };
