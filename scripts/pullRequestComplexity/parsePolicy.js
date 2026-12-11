import { readFileSync } from "node:fs";

// Subset of YAML used by .github/low-complexity-policy.yml.
// The workflow stays dependency-free: no package install on the runner.
// Indentation is spaces. Comments are full-line only. Two-space indent is what the file uses.

const TOP_LEVEL_FIELDS = new Set([
  "thresholds",
  "bases",
  "allowDraft",
  "allowFork",
  "title",
  "reviewerLogin",
  "label",
  "requiredChecks",
  "requiredCheckTimeoutSeconds",
  "denylist",
]);

const THRESHOLD_FIELDS = new Set(["maxFiles", "maxLines", "maxTopLevelAreas"]);
const TITLE_FIELDS = new Set(["enabled", "pattern"]);

export function parseSimpleYaml(source) {
  const lines = preprocess(source);
  if (lines.length === 0) throw new Error("Policy YAML is empty");
  const parsed = parseBlock(lines, 0, lines[0].indent);
  if (parsed.next !== lines.length) {
    throw new Error(`line ${lines[parsed.next].number}: unexpected content`);
  }
  if (parsed.value === null || typeof parsed.value !== "object" || Array.isArray(parsed.value)) {
    throw new Error("Policy YAML must be a mapping");
  }
  return parsed.value;
}

export function parsePolicy(source) {
  const raw = parseSimpleYaml(source);
  for (const key of Object.keys(raw)) {
    if (!TOP_LEVEL_FIELDS.has(key)) throw new Error(`Unknown policy field ${key}`);
  }

  const thresholds = raw.thresholds ?? {};
  if (thresholds === null || typeof thresholds !== "object" || Array.isArray(thresholds)) {
    throw new Error("Policy field thresholds must be a mapping");
  }
  for (const key of Object.keys(thresholds)) {
    if (!THRESHOLD_FIELDS.has(key)) throw new Error(`Unknown policy field thresholds.${key}`);
  }

  const title = raw.title ?? {};
  if (title === null || typeof title !== "object" || Array.isArray(title)) {
    throw new Error("Policy field title must be a mapping");
  }
  for (const key of Object.keys(title)) {
    if (!TITLE_FIELDS.has(key)) throw new Error(`Unknown policy field title.${key}`);
  }

  const policy = {
    thresholds: {
      maxFiles: requiredInteger(thresholds.maxFiles, "thresholds.maxFiles"),
      maxLines: requiredInteger(thresholds.maxLines, "thresholds.maxLines"),
      maxTopLevelAreas: requiredInteger(thresholds.maxTopLevelAreas, "thresholds.maxTopLevelAreas"),
    },
    bases: requiredStringArray(raw.bases, "bases"),
    allowDraft: requiredBoolean(raw.allowDraft, "allowDraft"),
    allowFork: requiredBoolean(raw.allowFork, "allowFork"),
    title: {
      enabled: requiredBoolean(title.enabled, "title.enabled"),
      pattern: requiredString(title.pattern, "title.pattern"),
    },
    reviewerLogin: requiredString(raw.reviewerLogin, "reviewerLogin"),
    label: requiredString(raw.label, "label"),
    requiredChecks: requiredStringArray(raw.requiredChecks, "requiredChecks"),
    requiredCheckTimeoutSeconds: requiredInteger(
      raw.requiredCheckTimeoutSeconds,
      "requiredCheckTimeoutSeconds",
    ),
    denylist: requiredStringArray(raw.denylist, "denylist"),
  };

  if (policy.bases.length === 0) throw new Error("Policy field bases must not be empty");
  if (policy.requiredCheckTimeoutSeconds < 1) {
    throw new Error("Policy field requiredCheckTimeoutSeconds must be at least 1");
  }

  try {
    RegExp(policy.title.pattern);
  } catch (error) {
    throw new Error(`Policy title.pattern is not a valid regular expression: ${error.message}`);
  }

  return policy;
}

export function loadPolicyFile(path) {
  return parsePolicy(readFileSync(path, "utf8"));
}

function preprocess(source) {
  const lines = [];
  const rawLines = String(source).split(/\r?\n/);
  for (let index = 0; index < rawLines.length; index += 1) {
    const raw = rawLines[index];
    if (raw.includes("\t")) {
      throw new Error(`line ${index + 1}: tabs are not allowed in the policy file`);
    }
    const text = raw.trim();
    if (text === "" || text.startsWith("#")) continue;
    const indent = raw.match(/^ */)?.[0].length ?? 0;
    lines.push({ number: index + 1, indent, text });
  }
  return lines;
}

function parseBlock(lines, start, indent) {
  if (start >= lines.length) throw new Error("Expected nested YAML content");
  if (lines[start].indent !== indent) {
    throw new Error(`line ${lines[start].number}: expected indent ${indent}`);
  }

  if (lines[start].text.startsWith("- ")) {
    const value = [];
    let index = start;
    while (index < lines.length && lines[index].indent === indent && lines[index].text.startsWith("- ")) {
      value.push(parseScalar(lines[index].text.slice(2).trim(), lines[index].number));
      index += 1;
    }
    return { value, next: index };
  }

  const value = {};
  let index = start;
  while (index < lines.length && lines[index].indent === indent) {
    const line = lines[index];
    if (line.text.startsWith("- ")) {
      throw new Error(`line ${line.number}: unexpected list item`);
    }
    const separator = line.text.indexOf(":");
    if (separator === -1) throw new Error(`line ${line.number}: expected a key`);
    const key = line.text.slice(0, separator).trim();
    const rest = line.text.slice(separator + 1).trim();
    if (key.length === 0) throw new Error(`line ${line.number}: expected a key`);

    if (rest === "") {
      if (index + 1 >= lines.length || lines[index + 1].indent <= indent) {
        value[key] = null;
        index += 1;
        continue;
      }
      const nested = parseBlock(lines, index + 1, lines[index + 1].indent);
      value[key] = nested.value;
      index = nested.next;
      continue;
    }

    value[key] = parseScalar(rest, line.number);
    index += 1;
  }

  return { value, next: index };
}

function parseScalar(raw, lineNumber) {
  if (raw === "true") return true;
  if (raw === "false") return false;
  if (raw === "null" || raw === "~") return null;
  if (/^-?\d+$/.test(raw)) return Number(raw);
  if (raw.startsWith("'") && raw.endsWith("'") && raw.length >= 2) {
    return raw.slice(1, -1).replaceAll("''", "'");
  }
  if (raw.startsWith('"') && raw.endsWith('"') && raw.length >= 2) {
    return parseDoubleQuoted(raw.slice(1, -1));
  }
  if (raw.startsWith("'") || raw.startsWith('"') || raw.endsWith("'") || raw.endsWith('"')) {
    throw new Error(`line ${lineNumber}: unmatched quote`);
  }
  return raw;
}

function parseDoubleQuoted(value) {
  let result = "";
  for (let index = 0; index < value.length; index += 1) {
    if (value[index] === "\\" && index + 1 < value.length) {
      const next = value[index + 1];
      if (next === "n") result += "\n";
      else if (next === "t") result += "\t";
      else if (next === "\\" || next === '"') result += next;
      else result += next;
      index += 1;
      continue;
    }
    result += value[index];
  }
  return result;
}

function requiredString(value, field) {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`Policy field ${field} must be a non-empty string`);
  }
  return value;
}

function requiredBoolean(value, field) {
  if (typeof value !== "boolean") throw new Error(`Policy field ${field} must be true or false`);
  return value;
}

function requiredInteger(value, field) {
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`Policy field ${field} must be a non-negative integer`);
  }
  return value;
}

function requiredStringArray(value, field) {
  if (!Array.isArray(value)) throw new Error(`Policy field ${field} must be a list`);
  return value.map((item, index) => {
    if (typeof item !== "string" || item.length === 0) {
      throw new Error(`Policy field ${field}[${index}] must be a non-empty string`);
    }
    return item;
  });
}
