import { firstDenylistMatch } from "./matchGlob.js";

/**
 * Classify a pull request diff against a low-complexity policy.
 * Pure: it does not read the repository or the network.
 * The caller must pass the policy from the base branch, never the head.
 *
 * @param {object} input
 * @param {Array<{ filename: string, previousFilename?: string, additions: number, deletions: number, binary?: boolean }>} input.files
 * @param {string} input.baseRef
 * @param {boolean} input.draft
 * @param {object} policy Normalized policy from parsePolicy.
 */
export function classify(input, policy) {
  if (!input || !Array.isArray(input.files)) throw new TypeError("files must be an array");
  const limits = readLimits(policy);
  const summary = summarize(input.files);

  const deny = (reason) => ({
    approve: false,
    reason,
    files: summary.files,
    lines: summary.lines,
    services: summary.services,
    limits,
    rule: null,
  });

  if (!Array.isArray(policy.bases) || !policy.bases.includes(input.baseRef)) {
    const allowed = Array.isArray(policy.bases) ? policy.bases.join(", ") : "";
    return deny(`Base \`${input.baseRef}\` is not an allowed base (${allowed}).`);
  }

  if (input.draft === true && policy.allowDraft !== true) {
    return deny("Pull request is a draft.");
  }

  if (!Array.isArray(policy.denylist)) throw new TypeError("policy.denylist must be an array");

  for (const file of input.files) {
    assertRelativePath(file.filename);
    if (typeof file.previousFilename === "string" && file.previousFilename.length > 0) {
      assertRelativePath(file.previousFilename);
      const previousPattern = firstDenylistMatch(file.previousFilename, policy.denylist);
      if (previousPattern) {
        return deny(
          `Path \`${file.filename}\` was renamed from \`${file.previousFilename}\`, which matches denylist pattern \`${previousPattern}\`.`,
        );
      }
    }

    const pattern = firstDenylistMatch(file.filename, policy.denylist);
    if (pattern) {
      return deny(`Path \`${file.filename}\` matches denylist pattern \`${pattern}\`.`);
    }
    if (file.binary === true) {
      return deny(`Path \`${file.filename}\` is binary, so its line count is unknown.`);
    }
  }

  if (summary.files > limits.maxFiles) {
    return deny(`Changed ${summary.files} files, above the maximum of ${limits.maxFiles}.`);
  }
  if (summary.lines > limits.maxLines) {
    return deny(`Changed ${summary.lines} lines, above the maximum of ${limits.maxLines}.`);
  }
  if (summary.services.length > limits.maxServices) {
    return deny(
      `Touches ${summary.services.length} services (${summary.services.join(", ")}), above the maximum of ${limits.maxServices}.`,
    );
  }

  return {
    approve: true,
    reason: null,
    files: summary.files,
    lines: summary.lines,
    services: summary.services,
    limits,
    rule: approvalRule(limits, input.baseRef),
  };
}

export function parseNumstat(text) {
  const files = [];
  for (const line of String(text).split(/\r?\n/)) {
    if (line.trim() === "") continue;
    const match = /^(\d+|-)\t(\d+|-)\t(.+)$/.exec(line);
    if (!match) throw new Error(`Invalid numstat line: ${line}`);
    const binary = match[1] === "-" || match[2] === "-";
    files.push({
      filename: match[3],
      additions: binary ? 0 : Number(match[1]),
      deletions: binary ? 0 : Number(match[2]),
      binary,
    });
  }
  return files;
}

function approvalRule(limits, baseRef) {
  const serviceLabel = limits.maxServices === 1 ? "service" : "services";
  return `within low-complexity thresholds on base ${baseRef}: at most ${limits.maxFiles} files, ${limits.maxLines} lines, and ${limits.maxServices} ${serviceLabel}, and no denylisted path`;
}

function readLimits(policy) {
  const limits = policy?.thresholds;
  if (
    !limits ||
    !Number.isInteger(limits.maxFiles) ||
    !Number.isInteger(limits.maxLines) ||
    !Number.isInteger(limits.maxServices)
  ) {
    throw new TypeError("policy.thresholds are incomplete");
  }
  return limits;
}

function summarize(files) {
  let lines = 0;
  const services = new Set();
  for (const file of files) {
    if (typeof file.filename !== "string" || file.filename.length === 0) {
      throw new TypeError("Each file needs a filename");
    }
    services.add(serviceName(file.filename));
    if (typeof file.previousFilename === "string" && file.previousFilename.length > 0) {
      services.add(serviceName(file.previousFilename));
    }
    if (file.binary === true) continue;
    if (
      !Number.isInteger(file.additions) ||
      file.additions < 0 ||
      !Number.isInteger(file.deletions) ||
      file.deletions < 0
    ) {
      throw new TypeError(`Invalid line counts for ${file.filename}`);
    }
    lines += file.additions + file.deletions;
  }
  return { files: files.length, lines, services: [...services].sort() };
}

function serviceName(filename) {
  const slash = filename.indexOf("/");
  if (slash === -1) return filename;
  return filename.slice(0, slash);
}

function assertRelativePath(filename) {
  if (filename.startsWith("/") || filename.split("/").includes("..")) {
    throw new TypeError(`Path \`${filename}\` is not a relative repository path`);
  }
}
