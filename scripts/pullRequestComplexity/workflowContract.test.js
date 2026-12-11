import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { selectChecksToWaitFor } from "./requiredChecks.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

test("the workflow does not filter bases and does not check out the pull request head", () => {
  const yaml = readFileSync(join(root, ".github/workflows/autoApproveLowComplexity.yml"), "utf8");
  assert.equal(/^\s*pull_request_target:/m.test(yaml), false);
  assert.match(yaml, /opened, synchronize, ready_for_review, reopened, edited/);
  assert.equal(/^\s*branches:/m.test(yaml), false);
  assert.match(yaml, /ref: \$\{\{ github\.event\.pull_request\.base\.sha \}\}/);
  assert.equal(yaml.includes("github.event.pull_request.head.sha"), false);
  assert.match(yaml, /contents: read/);
  assert.match(yaml, /^ {2}pull-requests: read$/m);
  assert.equal(/^ {2}pull-requests: write$/m.test(yaml), false);
  assert.match(yaml, /permission-pull-requests: write/);
  assert.match(yaml, /permission-contents: read/);
  assert.equal(yaml.includes("permission-administration"), false);
  assert.equal(/uses: actions\/[A-Za-z0-9-]+@v\d/.test(yaml), false);
  assert.match(yaml, /uses: actions\/checkout@[0-9a-f]{40}/);
  assert.match(yaml, /uses: actions\/create-github-app-token@[0-9a-f]{40}/);
});

test("approval goes through gh pr review --approve with the app token", () => {
  const script = readFileSync(join(root, "scripts/pullRequestComplexity/reviewPullRequest.js"), "utf8");
  assert.match(script, /"pr", "review"/);
  assert.match(script, /"--approve"/);
  assert.match(script, /"--body-file"/);
});

test("the review job does not wait for its own check", () => {
  assert.deepEqual(selectChecksToWaitFor(["test"], ["test", "review"], "review"), ["test"]);
  assert.deepEqual(selectChecksToWaitFor(["review"], [], "review"), []);
  assert.deepEqual(selectChecksToWaitFor([], [], "review"), []);
});
