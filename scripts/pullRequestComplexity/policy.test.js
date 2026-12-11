import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { firstDenylistMatch, matchGlob } from "./matchGlob.js";
import { loadPolicyFile, parsePolicy, parseSimpleYaml } from "./parsePolicy.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const policy = loadPolicyFile(join(root, ".github/low-complexity-policy.yml"));

test("the prototype policy keeps the simplified thresholds", () => {
  assert.equal(policy.thresholds.maxFiles, 10);
  assert.equal(policy.thresholds.maxLines, 200);
  assert.equal(policy.thresholds.maxServices, 1);
  assert.deepEqual(policy.bases, ["staging"]);
  assert.equal(policy.allowDraft, false);
  assert.equal(policy.label, "low-complexity");
  assert.deepEqual(policy.requiredChecks, ["test"]);
  assert.equal(policy.reviewerLogin, "low-complexity-prototype[bot]");
  assert.equal(policy.denylist.includes("**/requirements*.txt"), false);
  assert.equal(policy.denylist.includes("**/auth/**"), false);
});

test("the workflow, the policy, and a nested lockfile are denylisted", () => {
  assert.equal(
    firstDenylistMatch(".github/workflows/autoApproveLowComplexity.yml", policy.denylist),
    ".github/**",
  );
  assert.equal(
    firstDenylistMatch(".github/low-complexity-policy.yml", policy.denylist),
    ".github/**",
  );
  assert.equal(firstDenylistMatch("packages/app/yarn.lock", policy.denylist), "**/yarn.lock");
  assert.equal(firstDenylistMatch("client/a.ts", policy.denylist), null);
});

test("globs treat the first segment and a nested file differently", () => {
  assert.equal(matchGlob(".github/**", ".github/workflows/autoApproveLowComplexity.yml"), true);
  assert.equal(matchGlob(".github/**", "docs/a.md"), false);
  assert.equal(matchGlob("**/Dockerfile", "Dockerfile"), true);
  assert.equal(matchGlob("**/Dockerfile", "services/api/Dockerfile"), true);
  assert.equal(matchGlob("**/Dockerfile.*", "Dockerfile.dev"), true);
  assert.equal(matchGlob("**/Dockerfile.*", "Dockerfile"), false);
  assert.equal(matchGlob("**/*.tf", "infrastructure/main.tf"), true);
  assert.equal(matchGlob("**/*.tfvars", "prod.tfvars"), true);
  assert.equal(matchGlob("**/.env", ".env"), true);
  assert.equal(matchGlob("**/.env", ".env.local"), false);
  assert.equal(matchGlob("**/.env.*", "apps/web/.env.local"), true);
});

test("the policy parser ignores comments and reads nested lists", () => {
  const parsed = parseSimpleYaml(`
# comment
enabled: false
count: 2
title:
  pattern: '^[TAS-\\d+]'
items:
  - "a/**"
  - b
`);
  assert.equal(parsed.enabled, false);
  assert.equal(parsed.count, 2);
  assert.equal(parsed.title.pattern, "^[TAS-\\d+]");
  assert.deepEqual(parsed.items, ["a/**", "b"]);
});

test("an unknown policy field fails closed", () => {
  assert.throws(() => parsePolicy(`
thresholds:
  maxFiles: 10
  maxLines: 200
  maxServices: 1
bases:
  - staging
allowDraft: false
title:
  enabled: false
reviewerLogin: low-complexity-prototype[bot]
label: low-complexity
requiredChecks:
  - test
requiredCheckTimeoutSeconds: 60
denylist:
  - ".github/**"
`), /Unknown policy field title/);
});
