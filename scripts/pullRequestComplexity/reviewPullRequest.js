import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { classify } from "./classify.js";
import { DECISION_MARKER, formatDecision } from "./formatDecision.js";
import { loadPolicyFile } from "./parsePolicy.js";
import { selectChecksToWaitFor } from "./requiredChecks.js";

const API = "https://api.github.com";
const FAILED_CONCLUSIONS = new Set([
  "failure",
  "cancelled",
  "timed_out",
  "action_required",
  "startup_failure",
  "stale",
]);

async function main() {
  const repo = requireRepo(process.env.REPO);
  const number = requirePullNumber(process.env.PR_NUMBER);
  const appToken = requireEnv("APP_TOKEN");
  const actionsToken = requireEnv("ACTIONS_TOKEN");
  const policyPath = process.env.POLICY_PATH ?? ".github/low-complexity-policy.yml";
  const currentJob = process.env.CURRENT_JOB ?? "review";
  const policy = loadPolicyFile(policyPath);
  const reviewerLogin = process.env.APP_SLUG ? `${process.env.APP_SLUG}[bot]` : policy.reviewerLogin;
  console.log(`Reviewer login: ${reviewerLogin}`);

  const pullResponse = await github(`/repos/${repo}/pulls/${number}`, actionsToken);
  if (pullResponse.status !== 200) fail("Reading the pull request", pullResponse);
  const pull = pullResponse.body;
  if (pull.state !== "open") {
    console.log("Pull request is not open. Stopping without approval.");
    return;
  }

  const headRepo = pull.head?.repo?.full_name ?? "";
  const fork = headRepo !== repo;
  const baseRef = pull.base?.ref ?? "";
  const headSha = String(pull.head?.sha ?? "");
  if (!/^[0-9a-f]{40}$/i.test(headSha)) throw new Error(`Unexpected head SHA: ${headSha}`);

  if (fork) {
    // Fork workflows do not receive the app secret. Stop before any write.
    console.log("Fork pull requests are not auto-approved.");
    return;
  }

  const context = {
    repo,
    number,
    appToken,
    actionsToken,
    policy,
    reviewerLogin,
    headSha,
  };

  if (!policy.bases.includes(baseRef)) {
    const decision = classify(
      { files: [], baseRef, draft: Boolean(pull.draft), fork: false, title: pull.title ?? "" },
      policy,
    );
    await publishRejection(context, decision.reason, { dismiss: true });
    return;
  }

  if (process.env.WITHDRAW_ONLY === "true") {
    console.log("Base is allowed. This job does not approve.");
    return;
  }

  if (process.env.TESTS_PASSED !== "true") {
    await publishRejection(context, "Classifier tests failed on the base branch.", { dismiss: true });
    return;
  }

  const protection = await protectionChecks(repo, baseRef, actionsToken);
  const checksToWait = selectChecksToWaitFor(policy.requiredChecks, protection, currentJob);
  console.log(`Waiting for checks: ${checksToWait.join(", ") || "(none)"}`);
  const checks = await waitForChecks(
    repo,
    headSha,
    checksToWait,
    actionsToken,
    policy.requiredCheckTimeoutSeconds,
  );
  if (!checks.ok) {
    if (checks.dismiss) {
      await publishRejection(context, checks.reason, { dismiss: true });
      return;
    }
    await upsertComment(context, formatDecision({ approve: false, reason: checks.reason }));
    console.error(checks.reason);
    process.exitCode = 1;
    return;
  }

  const apiFiles = await githubAll(`/repos/${repo}/pulls/${number}/files`, actionsToken);
  if (typeof pull.changed_files === "number" && apiFiles.length < pull.changed_files) {
    await publishRejection(
      context,
      `GitHub returned ${apiFiles.length} of ${pull.changed_files} changed files. Refusing to approve a truncated file list.`,
      { dismiss: true },
    );
    return;
  }

  const decision = classify(
    {
      files: apiFiles.map(normalizeApiFile),
      baseRef,
      draft: Boolean(pull.draft),
      fork: false,
      title: pull.title ?? "",
    },
    policy,
  );
  console.log(
    JSON.stringify({
      approve: decision.approve,
      reason: decision.reason,
      files: decision.files,
      lines: decision.lines,
      services: decision.services,
    }),
  );

  const body = formatDecision(decision, { headSha });
  if (decision.approve) {
    await approvePullRequest(context, body);
    await ensureLabel(context);
    await addLabel(context);
    await upsertComment(context, body);
    return;
  }

  await publishRejection(context, decision.reason, { dismiss: true });
}

async function publishRejection(context, reason, { dismiss }) {
  const dismissNote = dismiss ? await dismissOurApprovals(context, reason) : null;
  const fullReason = dismissNote ? `${reason} ${dismissNote}` : reason;
  await upsertComment(context, formatDecision({ approve: false, reason: fullReason }));
  await removeLabel(context);
  console.log(fullReason);
}

async function approvePullRequest(context, body) {
  // Always submit a new approval. Branch protection dismisses the previous
  // approval when the head changes, which can race this job.
  // GITHUB_TOKEN cannot approve a pull request. This runs as the GitHub App.
  const directory = mkdtempSync(join(tmpdir(), "low-complexity-"));
  const bodyFile = join(directory, "review.txt");
  try {
    writeFileSync(bodyFile, body);
    const stdout = execFileSync(
      "gh",
      ["pr", "review", String(context.number), "--repo", context.repo, "--approve", "--body-file", bodyFile],
      {
        env: { ...process.env, GH_TOKEN: context.appToken, GITHUB_TOKEN: context.appToken },
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    if (stdout.trim()) console.log(stdout.trim());
  } catch (error) {
    const stderr = error.stderr?.toString?.() ?? "";
    const stdout = error.stdout?.toString?.() ?? "";
    throw new Error(`gh pr review --approve failed: ${stderr || stdout || error.message}`);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

async function dismissOurApprovals(context, reason) {
  const reviews = await githubAll(`/repos/${context.repo}/pulls/${context.number}/reviews`, context.appToken);
  let denied = false;
  for (const review of reviews) {
    if (review.state !== "APPROVED" || review.user?.login !== context.reviewerLogin) continue;
    const response = await github(
      `/repos/${context.repo}/pulls/${context.number}/reviews/${review.id}/dismissals`,
      context.appToken,
      {
        method: "PUT",
        body: { message: reason.slice(0, 1000), event: "DISMISS" },
      },
    );
    if (response.status === 200) continue;
    if (response.status === 422) {
      console.log(`Review ${review.id} was already dismissed or could not be dismissed (422).`);
      continue;
    }
    if (response.status === 403) {
      denied = true;
      console.error(`Dismissing review ${review.id} was forbidden (403). ${response.body?.message ?? ""}`);
      continue;
    }
    fail(`Dismissing review ${review.id}`, response);
  }
  if (!denied) return null;
  return "The app could not dismiss an existing approval (HTTP 403). A new push still drops a stale approval because branch protection dismisses it.";
}

async function upsertComment(context, body) {
  const comments = await githubAll(
    `/repos/${context.repo}/issues/${context.number}/comments`,
    context.appToken,
  );
  const ours = comments.filter(
    (comment) => comment.user?.login === context.reviewerLogin && (comment.body ?? "").includes(DECISION_MARKER),
  );
  if (ours.length === 0) {
    const created = await github(`/repos/${context.repo}/issues/${context.number}/comments`, context.appToken, {
      method: "POST",
      body: { body },
    });
    if (created.status !== 201) fail("Creating the decision comment", created);
    return;
  }
  for (const comment of ours) {
    const updated = await github(`/repos/${context.repo}/issues/comments/${comment.id}`, context.appToken, {
      method: "PATCH",
      body: { body },
    });
    if (updated.status !== 200) fail("Updating the decision comment", updated);
  }
}

async function ensureLabel(context) {
  const label = context.policy.label;
  const existing = await github(`/repos/${context.repo}/labels/${encodeURIComponent(label)}`, context.appToken);
  if (existing.status === 200) return;
  if (existing.status !== 404) fail(`Reading label ${label}`, existing);
  const created = await github(`/repos/${context.repo}/labels`, context.appToken, {
    method: "POST",
    body: {
      name: label,
      color: "0E8A16",
      description: "Eligible for low-complexity auto-approval",
    },
  });
  if (created.status !== 201 && created.status !== 422) fail(`Creating label ${label}`, created);
}

async function addLabel(context) {
  const response = await github(`/repos/${context.repo}/issues/${context.number}/labels`, context.appToken, {
    method: "POST",
    body: { labels: [context.policy.label] },
  });
  if (response.status !== 200 && response.status !== 201) fail("Adding the low-complexity label", response);
}

async function removeLabel(context) {
  const response = await github(
    `/repos/${context.repo}/issues/${context.number}/labels/${encodeURIComponent(context.policy.label)}`,
    context.appToken,
    { method: "DELETE" },
  );
  if (response.status === 200 || response.status === 204 || response.status === 404) return;
  fail("Removing the low-complexity label", response);
}

async function protectionChecks(repo, branch, token) {
  const response = await github(
    `/repos/${repo}/branches/${encodeURIComponent(branch)}/protection/required_status_checks`,
    token,
  );
  if (response.status === 404 || response.status === 403) {
    console.log(`Required status checks are not readable (${response.status}). Using the policy list only.`);
    return [];
  }
  if (response.status !== 200) fail("Reading required status checks", response);
  const contexts = Array.isArray(response.body?.contexts) ? response.body.contexts : [];
  const checks = Array.isArray(response.body?.checks) ? response.body.checks.map((check) => check.context) : [];
  return [...contexts, ...checks];
}

async function waitForChecks(repo, sha, names, token, timeoutSeconds) {
  if (names.length === 0) return { ok: true };
  const deadline = Date.now() + timeoutSeconds * 1000;
  for (;;) {
    const runs = await listCheckRuns(repo, sha, token);
    const statusResponse = await github(`/repos/${repo}/commits/${sha}/status`, token);
    if (statusResponse.status !== 200) fail("Reading commit status", statusResponse);
    const statuses = Array.isArray(statusResponse.body?.statuses) ? statusResponse.body.statuses : [];
    const pending = [];
    for (const name of names) {
      const state = outcomeFor(name, runs, statuses);
      if (state === "success") continue;
      if (FAILED_CONCLUSIONS.has(state)) {
        return { ok: false, dismiss: true, reason: `Required check \`${name}\` finished with \`${state}\`.` };
      }
      pending.push(name);
    }
    if (pending.length === 0) return { ok: true };
    if (Date.now() >= deadline) {
      return {
        ok: false,
        dismiss: false,
        reason: `Required check \`${pending.join("`, `")}\` did not finish within ${timeoutSeconds}s.`,
      };
    }
    console.log(`Still waiting for ${pending.join(", ")}.`);
    await sleep(15_000);
  }
}

function outcomeFor(name, runs, statuses) {
  const matching = runs.filter((run) => run.name === name || run.name?.endsWith(` / ${name}`));
  if (matching.length > 0) {
    const latest = matching.reduce((best, run) => (run.id > best.id ? run : best));
    if (latest.status !== "completed") return "pending";
    return latest.conclusion ?? "pending";
  }
  const status = statuses.find((item) => item.context === name);
  if (!status) return "missing";
  if (status.state === "success") return "success";
  if (status.state === "pending") return "pending";
  if (status.state === "failure" || status.state === "error") return "failure";
  return status.state;
}

async function listCheckRuns(repo, sha, token) {
  const runs = [];
  for (let page = 1; page <= 10; page += 1) {
    const response = await github(`/repos/${repo}/commits/${sha}/check-runs?per_page=100&page=${page}`, token);
    if (response.status !== 200) fail("Reading check runs", response);
    const batch = response.body?.check_runs ?? [];
    runs.push(...batch);
    if (batch.length < 100) break;
  }
  return runs;
}

function normalizeApiFile(file) {
  return {
    filename: file.filename,
    previousFilename: file.previous_filename,
    additions: integerCount(file.additions, file.filename),
    deletions: integerCount(file.deletions, file.filename),
  };
}

function integerCount(value, filename) {
  if (value == null) return 0;
  if (typeof value === "number" && Number.isInteger(value) && value >= 0) return value;
  throw new Error(`Unexpected line count for ${filename}: ${value}`);
}

async function githubAll(path, token) {
  const items = [];
  for (let page = 1; page <= 30; page += 1) {
    const response = await github(withPage(path, page), token);
    if (response.status !== 200) fail(`GET ${path}`, response);
    if (!Array.isArray(response.body) || response.body.length === 0) break;
    items.push(...response.body);
    if (response.body.length < 100) break;
  }
  return items;
}

function withPage(path, page) {
  const joiner = path.includes("?") ? "&" : "?";
  return `${path}${joiner}per_page=100&page=${page}`;
}

async function github(path, token, { method = "GET", body } = {}) {
  const response = await fetch(`${API}${path}`, {
    method,
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${token}`,
      "User-Agent": "low-complexity-prototype",
      "X-GitHub-Api-Version": "2022-11-28",
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  let parsed = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = { message: text };
    }
  }
  return { status: response.status, body: parsed };
}

function fail(action, response) {
  const message = response.body?.message ?? "";
  throw new Error(`${action} failed (${response.status}) ${message}`.trim());
}

function requireEnv(name) {
  const value = process.env[name];
  if (!value) throw new Error(`Missing ${name}`);
  return value;
}

function requireRepo(value) {
  if (!value || !/^[^/\s]+\/[^/\s]+$/.test(value)) throw new Error("REPO must be owner/name");
  return value;
}

function requirePullNumber(value) {
  if (!value || !/^\d+$/.test(value)) throw new Error("PR_NUMBER must be digits");
  return value;
}

const entry = process.argv[1] ? resolve(process.argv[1]) : "";
if (entry === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error.message ?? error);
    process.exitCode = 1;
  });
}
