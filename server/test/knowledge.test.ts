import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  ALWAYS_BEGIN,
  ALWAYS_END,
  docFromTextFile,
  KnowledgeError,
  listKnowledge,
  looksBinary,
  mergeManagedBlock,
  parseFrontmatter,
  parseManifest,
  planKnowledgeFiles,
  renderAlwaysBlock,
  renderSkill,
  removeKnowledge,
  slugify,
  upsertKnowledge,
  validateKnowledgeInput,
  type KnowledgeDoc,
} from "../src/lib/knowledge.ts";

const base = {
  title: "Reporting conventions",
  description: "Use when writing SQL reports",
  content: "# Rules\n\nAlways alias aggregates.",
  apply: "on-demand" as const,
  enabled: true,
};

function doc(over: Partial<KnowledgeDoc> = {}): KnowledgeDoc {
  return {
    id: "reporting",
    title: "Reporting",
    description: "Use when writing reports",
    content: "Body",
    tags: [],
    apply: "on-demand",
    enabled: true,
    requireRead: false,
    updatedAt: new Date(0).toISOString(),
    ...over,
  };
}

test("slugify: ascii titles become readable slugs", () => {
  assert.equal(slugify("Reporting conventions"), "reporting-conventions");
  assert.equal(slugify("  API / DB  Rules!!  "), "api-db-rules");
  assert.equal(slugify("a".repeat(80)).length, 48);
});

test("slugify: non-latin titles still produce a valid id", () => {
  // id must stay ASCII (it is a skill directory name), so Thai falls back.
  assert.equal(slugify("รายงาน รอบเดือน"), "doc");
  assert.equal(slugify(""), "doc");
});

test("validate: fills defaults and derives a description", () => {
  const doc = validateKnowledgeInput({ title: "Testing", content: "## Run tests\n\nUse node --test" });
  assert.equal(doc.id, "testing");
  assert.equal(doc.apply, "on-demand");
  assert.equal(doc.enabled, true);
  assert.equal(doc.description, "Run tests");
  assert.ok(doc.updatedAt);
});

test("validate: deriving an id never collides with an existing one", () => {
  const doc = validateKnowledgeInput({ title: "รายงาน", content: "x" }, ["doc", "doc-2"]);
  assert.equal(doc.id, "doc-3");
});

test("validate: rejects missing title, empty content, and bad apply", () => {
  assert.throws(() => validateKnowledgeInput({ content: "x" }), KnowledgeError);
  assert.throws(() => validateKnowledgeInput({ title: "t", content: "   " }), KnowledgeError);
  assert.throws(
    () => validateKnowledgeInput({ title: "t", content: "x", apply: "sometimes" }),
    KnowledgeError,
  );
});

test("validate: id must be a safe slug", () => {
  assert.throws(
    () => validateKnowledgeInput({ ...base, id: "../escape" }),
    (err: unknown) => err instanceof KnowledgeError && err.code === "BAD_KNOWLEDGE_ID",
  );
  assert.throws(() => validateKnowledgeInput({ ...base, id: "path/../etc" }), KnowledgeError);
  // ids are lower-cased rather than rejected, so a typed "UPPER" still works
  assert.equal(validateKnowledgeInput({ ...base, id: "UPPER" }).id, "upper");
});

test("validate: description is forced to one line and capped", () => {
  const doc = validateKnowledgeInput({ ...base, description: "  one\n  two  " });
  assert.equal(doc.description, "one two");
  const long = validateKnowledgeInput({ ...base, description: "x".repeat(900) });
  assert.equal(long.description.length, 500);
});

test("validate: tags accept a comma string, dedupe, and reject junk", () => {
  assert.deepEqual(validateKnowledgeInput({ ...base, tags: "sql, reports ,sql" }).tags, [
    "sql",
    "reports",
  ]);
  assert.throws(() => validateKnowledgeInput({ ...base, tags: ["<script>"] }), KnowledgeError);
});

test("validate: requireRead is only meaningful for on-demand documents", () => {
  assert.equal(validateKnowledgeInput({ ...base, requireRead: true }).requireRead, true);
  assert.equal(
    validateKnowledgeInput({ ...base, requireRead: true, apply: "always" }).requireRead,
    false,
  );
});

test("renderSkill: valid frontmatter with an escaped description", () => {
  const out = renderSkill(doc({ description: 'Use for "quoted" things' }));
  assert.match(out, /^---\nname: kb-reporting\ndescription: /);
  assert.match(out, /description: "Use for \\"quoted\\" things"/);
  assert.ok(out.includes("# Reporting"));
  assert.ok(out.includes("Body"));
  // exactly two `---` fences, so pi parses the frontmatter
  assert.equal(out.split("\n").filter((line) => line === "---").length, 2);
});

test("renderAlwaysBlock: only enabled always-on docs, wrapped in markers", () => {
  const none = renderAlwaysBlock([doc({ apply: "on-demand" }), doc({ enabled: false })]);
  assert.equal(none, "");

  const block = renderAlwaysBlock([
    doc({ id: "a", title: "Rule A", apply: "always", content: "Do A." }),
    doc({ id: "b", title: "Rule B", apply: "always", content: "Do B." }),
    doc({ id: "c", title: "Other", apply: "on-demand" }),
  ]);
  assert.ok(block.startsWith(ALWAYS_BEGIN));
  assert.ok(block.trimEnd().endsWith(ALWAYS_END));
  assert.ok(block.includes("## Rule A"));
  assert.ok(block.includes("Do B."));
  assert.ok(!block.includes("## Other"));
});

test("renderAlwaysBlock: keeps the body byte-for-byte (no newline collapsing)", () => {
  const body = "```ts\nconst a = 1;\n\n\nconst b = 2;\n```";
  const block = renderAlwaysBlock([doc({ apply: "always", content: body })]);
  assert.ok(block.includes(body));
});

test("mergeManagedBlock: appends below existing operator instructions", () => {
  const merged = mergeManagedBlock("# My rules\n\nBe nice.\n", "BLOCK\n");
  assert.equal(merged, "# My rules\n\nBe nice.\n\nBLOCK\n");
});

test("mergeManagedBlock: replaces a previous block in place", () => {
  const existing = `before\n\n${ALWAYS_BEGIN}\nold\n${ALWAYS_END}\nafter\n`;
  const merged = mergeManagedBlock(existing, `${ALWAYS_BEGIN}\nnew\n${ALWAYS_END}\n`);
  assert.equal(merged, `before\n\n${ALWAYS_BEGIN}\nnew\n${ALWAYS_END}\n\nafter\n`);
  assert.ok(!merged.includes("old"));
});

test("mergeManagedBlock: an empty block removes only the managed region", () => {
  const existing = `before\n\n${ALWAYS_BEGIN}\nold\n${ALWAYS_END}\n\nafter\n`;
  assert.equal(mergeManagedBlock(existing, ""), "before\n\nafter\n");
  // nothing of ours -> the file is left byte-identical
  assert.equal(mergeManagedBlock("keep me\n", ""), "keep me\n");
});

test("mergeManagedBlock: a truncated block is replaced, not duplicated", () => {
  const existing = `top\n${ALWAYS_BEGIN}\nunterminated tail`;
  const merged = mergeManagedBlock(existing, `${ALWAYS_BEGIN}\nfresh\n${ALWAYS_END}\n`);
  assert.equal(merged, `top\n\n${ALWAYS_BEGIN}\nfresh\n${ALWAYS_END}\n`);
});

test("planKnowledgeFiles: on-demand docs become skills, always docs become a block", () => {
  const plan = planKnowledgeFiles([
    doc({ id: "style", apply: "on-demand", content: "Style rules" }),
    doc({ id: "safety", apply: "always", content: "Never force push" }),
    doc({ id: "off", enabled: false, content: "ignored" }),
    doc({ id: "empty", content: "   " }),
  ]);
  assert.deepEqual(
    plan.files.map((f) => f.path),
    ["skills/kb-style/SKILL.md"],
  );
  assert.deepEqual(plan.skillDirs, ["skills/kb-style"]);
  assert.ok(plan.alwaysBlock.includes("Never force push"));
  assert.ok(!plan.alwaysBlock.includes("ignored"));
});

test("parseManifest: keeps only paths this module could have written", () => {
  const manifest = parseManifest(
    JSON.stringify({ version: 1, skillDirs: ["skills/kb-a", "skills/other", "../../etc", 42] }),
  );
  assert.deepEqual(manifest.skillDirs, ["skills/kb-a"]);
  assert.deepEqual(parseManifest("not json").skillDirs, []);
});

test("planKnowledgeFiles: requireRead docs are listed for the guard", () => {
  const plan = planKnowledgeFiles([
    doc({ id: "must", requireRead: true }),
    doc({ id: "opt", requireRead: false }),
    doc({ id: "off", requireRead: true, enabled: false }),
    doc({ id: "always", apply: "always", requireRead: true }),
  ]);
  assert.deepEqual(plan.required, [
    { id: "must", title: "Reporting", path: "skills/kb-must/SKILL.md" },
  ]);
});

// ── Uploading a file ───────────────────────────────────────────────────

test("parseFrontmatter: plain markdown is untouched", () => {
  const { data, body } = parseFrontmatter("# Title\n\ntext\n");
  assert.deepEqual(data, {});
  assert.equal(body, "# Title\n\ntext\n");
});

test("parseFrontmatter: reads key/value pairs and strips them from the body", () => {
  const raw = [
    "---",
    'description: "Use when reviewing API code"',
    "apply: always",
    "require-read: true",
    "tags: backend, api",
    "---",
    "",
    "# Rules",
    "Be careful.",
  ].join("\n");
  const { data, body } = parseFrontmatter(raw);
  assert.equal(data.description, "Use when reviewing API code");
  assert.equal(data.apply, "always");
  assert.equal(data["require-read"], "true");
  assert.equal(body, "# Rules\nBe careful.");
});

test("parseFrontmatter: an unterminated block is not frontmatter", () => {
  const raw = "---\nnot: closed\n# body";
  assert.deepEqual(parseFrontmatter(raw).data, {});
  assert.equal(parseFrontmatter(raw).body, raw);
});

test("docFromTextFile: title from filename, mode from frontmatter", () => {
  const created = docFromTextFile("team-api-rules.md", "# API\n\nUse paging.");
  assert.equal(created.id, "team-api-rules");
  assert.equal(created.title, "team-api-rules");
  assert.equal(created.apply, "on-demand");
  assert.equal(created.requireRead, false);
  assert.equal(created.content, "# API\n\nUse paging.");

  const configured = docFromTextFile(
    "style.md",
    "---\ntitle: Style guide\ndescription: Use for all edits\napply: always\ntags: [css, ui]\n---\nBody",
  );
  assert.equal(configured.title, "Style guide");
  assert.equal(configured.id, "style-guide");
  assert.equal(configured.description, "Use for all edits");
  assert.equal(configured.apply, "always");
  assert.deepEqual(configured.tags, ["css", "ui"]);
  assert.equal(configured.content, "Body");
});

test("docFromTextFile: uploading the same file updates that document", () => {
  const first = docFromTextFile("rules.md", "v1");
  const again = docFromTextFile("rules.md", "v2", [first.id], { replaceExisting: true });
  assert.equal(again.id, first.id);
  // without the option a second file with the same name becomes `rules-2`
  const separate = docFromTextFile("rules.md", "v2", [first.id]);
  assert.equal(separate.id, "rules-2");
});

test("docFromTextFile: explicit frontmatter id wins over the filename", () => {
  const created = docFromTextFile("whatever.md", "---\nid: canonical-id\n---\nBody");
  assert.equal(created.id, "canonical-id");
});

test("docFromTextFile: an empty file is rejected", () => {
  assert.throws(() => docFromTextFile("empty.md", ""), KnowledgeError);
});

test("looksBinary: NUL bytes mean not-text, text passes", () => {
  assert.equal(looksBinary(new TextEncoder().encode("# fine\n")), false);
  assert.equal(looksBinary(new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x00, 0x31])), true);
});

test("store: upsert, list order, and removal round-trip on disk", () => {
  const dir = mkdtempSync(join(tmpdir(), "harness-kb-"));
  const previous = process.env.KNOWLEDGE_FILE;
  process.env.KNOWLEDGE_FILE = join(dir, "knowledge.json");
  try {
    upsertKnowledge(validateKnowledgeInput({ ...base, id: "zeta", title: "Zeta" }));
    upsertKnowledge(validateKnowledgeInput({ ...base, id: "alpha", title: "Alpha" }));
    assert.deepEqual(
      listKnowledge().map((d) => d.id),
      ["alpha", "zeta"],
    );

    // an upsert of an existing id replaces instead of duplicating
    upsertKnowledge(validateKnowledgeInput({ ...base, id: "alpha", title: "Alpha 2" }));
    assert.equal(listKnowledge().length, 2);
    assert.equal(listKnowledge()[0]?.title, "Alpha 2");

    removeKnowledge("alpha");
    assert.deepEqual(
      listKnowledge().map((d) => d.id),
      ["zeta"],
    );
  } finally {
    if (previous === undefined) delete process.env.KNOWLEDGE_FILE;
    else process.env.KNOWLEDGE_FILE = previous;
    rmSync(dir, { recursive: true, force: true });
  }
});
