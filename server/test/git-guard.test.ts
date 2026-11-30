/**
 * Tests for the git-approval extension that ships to target containers.
 *
 * The asset is plain JavaScript (it runs inside pi, not here), so it is imported
 * directly. These assertions are the guard's contract: a false negative would let
 * the agent commit without the operator seeing it.
 */

import { test } from "node:test";
import assert from "node:assert/strict";

// @ts-expect-error — plain JS asset without type declarations
import { isReadOnly, riskySegments } from "../assets/harness-git-guard.js";

function risky(command: string): boolean {
  return riskySegments(command).length > 0;
}

test("read-only git commands are not gated", () => {
  for (const command of [
    "git status",
    "git status --porcelain",
    "git log --oneline -5",
    "git diff HEAD~1",
    "git show HEAD --stat",
    "git rev-parse --show-toplevel",
    "git ls-files | wc -l",
    "git blame src/app.ts",
    "git branch",
    "git branch -a",
    "git branch -l",
    "git tag",
    'git tag -l "v*"',
    "git remote -v",
    "git stash list",
    "git config --get user.name",
    "git -C /work log -1",
    "git merge-base HEAD main",
  ]) {
    assert.equal(risky(command), false, `should be allowed: ${command}`);
  }
});

test("mutating git commands require approval", () => {
  for (const command of [
    "git commit -m x",
    "git push origin main",
    "git pull",
    "git fetch origin",
    "git add .",
    "git reset --hard",
    "git clean -fdx",
    "git checkout .",
    "git switch main",
    "git restore src/app.ts",
    "git stash",
    "git merge main",
    "git rebase -i HEAD~3",
    "git revert HEAD",
    "git cherry-pick abc123",
    "git branch new-feature",
    "git branch -D feature",
    "git tag v1.0.0",
    "git tag -a v1 -m msg",
    "git remote add up https://x",
    "git config user.name bob",
    "git worktree add ../wt",
    "git init",
    "git gc --prune=now",
  ]) {
    assert.equal(risky(command), true, `should be gated: ${command}`);
  }
});

test("compounds, wrappers and global flags are not a bypass", () => {
  const cases = [
    "cd repo && git add . && git commit -m x",
    "git add .; git commit -m x",
    "FOO=1 git push",
    "sudo git commit -m x",
    "env GIT_AUTHOR_NAME=x git commit -m x",
    "/usr/bin/git commit -m x",
    "git -C /work commit -m x",
    "git -c user.name=x commit -m x",
    "$(git rev-parse HEAD) && git push",
    "true || git push",
  ];
  for (const command of cases) {
    assert.equal(risky(command), true, `should be gated: ${command}`);
  }
});

test("unrelated mentions of git are ignored", () => {
  for (const command of [
    'echo "git commit -m x"',
    "grep -rn git README.md",
    "npm run build",
    "cat .gitignore",
    "gitk",
  ]) {
    assert.equal(risky(command), false, `should be allowed: ${command}`);
  }
});

test("isReadOnly classifies a single segment", () => {
  assert.equal(isReadOnly("git status"), true);
  assert.equal(isReadOnly("git commit -m x"), false);
  assert.equal(isReadOnly("echo hello"), true);
});
