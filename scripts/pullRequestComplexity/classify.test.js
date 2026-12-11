import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { classify, parseNumstat } from "./classify.js";
import { formatDecision } from "./formatDecision.js";
import { loadPolicyFile } from "./parsePolicy.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const policy = loadPolicyFile(join(root, ".github/low-complexity-policy.yml"));
const fixturesDir = join(dirname(fileURLToPath(import.meta.url)), "fixtures");

const fixtureNames = [
  "small-diff.json",
  "lockfile.json",
  "two-areas.json",
  "policy-changed.json",
  "wrong-base.json",
];

for (const fixtureName of fixtureNames) {
  const fixture = JSON.parse(readFileSync(join(fixturesDir, fixtureName), "utf8"));
  test(fixture.name, () => {
    const verdict = classify(fixture.input, policy);
    assert.equal(verdict.approve, fixture.expect.approve);
    if (fixture.expect.reason) assert.equal(verdict.reason, fixture.expect.reason);
    if (fixture.expect.files != null) assert.equal(verdict.files, fixture.expect.files);
    if (fixture.expect.lines != null) assert.equal(verdict.lines, fixture.expect.lines);
    if (fixture.expect.areas) assert.deepEqual(verdict.areas, fixture.expect.areas);
    if (fixture.expect.approve) {
      assert.match(verdict.rule, new RegExp(`base ${fixture.input.baseRef}`));
      assert.match(verdict.rule, new RegExp(`${policy.thresholds.maxFiles} files`));
      assert.match(verdict.rule, new RegExp(`${policy.thresholds.maxLines} lines`));
      const comment = formatDecision(verdict);
      assert.match(comment, new RegExp(`Files: ${verdict.files}`));
      assert.match(comment, new RegExp(`Lines: ${verdict.lines}`));
      assert.match(comment, new RegExp(verdict.areas[0]));
      assert.match(comment, new RegExp(escapeRegExp(verdict.rule)));
    }
    if (fixture.headPolicy) {
      const relaxed = classify(fixture.input, fixture.headPolicy);
      assert.equal(relaxed.approve, true);
      assert.equal(verdict.approve, false);
    }
  });
}

test("two files in the same top-level area stay eligible", () => {
  const verdict = classify(pull([
    { filename: "docs/a.md", additions: 1, deletions: 0 },
    { filename: "docs/b.md", additions: 2, deletions: 0 },
  ]), policy);
  assert.equal(verdict.approve, true);
  assert.deepEqual(verdict.areas, ["docs"]);
  assert.equal(verdict.lines, 3);
});

test("file and line thresholds use the sum of additions and deletions", () => {
  const tenFiles = Array.from({ length: 10 }, (_, index) => ({
    filename: `docs/f${index}.md`,
    additions: 1,
    deletions: 0,
  }));
  assert.equal(classify(pull(tenFiles), policy).approve, true);
  assert.equal(classify(pull([...tenFiles, { filename: "docs/extra.md", additions: 1, deletions: 0 }]), policy).approve, false);
  assert.match(
    classify(pull([...tenFiles, { filename: "docs/extra.md", additions: 1, deletions: 0 }]), policy).reason,
    /11 files/,
  );

  assert.equal(classify(pull([{ filename: "docs/a.md", additions: 100, deletions: 100 }]), policy).approve, true);
  const over = classify(pull([{ filename: "docs/a.md", additions: 100, deletions: 101 }]), policy);
  assert.equal(over.approve, false);
  assert.match(over.reason, /201 lines/);
});

test("drafts, forks, and a renamed lockfile are rejected", () => {
  assert.equal(classify({ ...pull([{ filename: "docs/a.md", additions: 1, deletions: 0 }]), draft: true }, policy).reason, "Pull request is a draft.");
  assert.equal(classify({ ...pull([{ filename: "docs/a.md", additions: 1, deletions: 0 }]), fork: true }, policy).reason, "Pull request comes from a fork.");
  const renamed = classify(pull([{
    filename: "docs/notes.md",
    previousFilename: "yarn.lock",
    additions: 1,
    deletions: 1,
  }]), policy);
  assert.equal(renamed.approve, false);
  assert.match(renamed.reason, /yarn\.lock/);
  assert.match(renamed.reason, /denylist/);
});

test("dockerfiles, env files, and manifests are denylisted", () => {
  for (const filename of ["services/api/Dockerfile", "Dockerfile.dev", ".env.local", "app/package.json", "requirements-dev.txt", "db/migrations/001_init.sql", "prisma/schema.prisma"]) {
    const verdict = classify(pull([{ filename, additions: 1, deletions: 0 }]), policy);
    assert.equal(verdict.approve, false, filename);
    assert.match(verdict.reason, /denylist/);
  }
});

test("the title pattern is off unless the policy enables it", () => {
  const docs = pull([{ filename: "docs/a.md", additions: 1, deletions: 0 }]);
  assert.equal(classify({ ...docs, title: "Update docs" }, policy).approve, true);
  const enabled = { ...policy, title: { enabled: true, pattern: policy.title.pattern } };
  assert.equal(classify({ ...docs, title: "Update docs" }, enabled).approve, false);
  assert.equal(classify({ ...docs, title: "T" }, enabled).approve, true);
});

test("binary numstat is not approved", () => {
  const files = parseNumstat("-\t-\tassets/logo.png\n");
  const verdict = classify(pull(files), policy);
  assert.equal(verdict.approve, false);
  assert.match(verdict.reason, /binary/);
});

test("numstat lines become additions and deletions", () => {
  const files = parseNumstat("12\t2\tdocs/scope.md\n");
  assert.deepEqual(files, [{ filename: "docs/scope.md", additions: 12, deletions: 2, binary: false }]);
});

function pull(files) {
  return {
    files,
    baseRef: "staging",
    draft: false,
    fork: false,
    title: "Update docs",
  };
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
