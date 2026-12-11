// A small glob matcher for policy denylist entries.
// `**` crosses path segments. `*` and `?` stay inside one segment.

export function globToRegExp(pattern) {
  if (typeof pattern !== "string" || pattern.length === 0) {
    throw new TypeError("Glob pattern must be a non-empty string");
  }

  let source = "^";
  let index = 0;
  while (index < pattern.length) {
    if (pattern.startsWith("**/", index)) {
      source += "(?:.*/)?";
      index += 3;
      continue;
    }
    if (pattern.startsWith("**", index)) {
      source += ".*";
      index += 2;
      continue;
    }

    const char = pattern[index];
    index += 1;
    if (char === "*") {
      source += "[^/]*";
      continue;
    }
    if (char === "?") {
      source += "[^/]";
      continue;
    }
    if ("\\^$+?.()|{}[]".includes(char)) {
      source += `\\${char}`;
      continue;
    }
    source += char;
  }

  source += "$";
  return new RegExp(source);
}

export function matchGlob(pattern, path) {
  return globToRegExp(pattern).test(path);
}

export function firstDenylistMatch(path, denylist) {
  for (const pattern of denylist) {
    if (matchGlob(pattern, path)) return pattern;
  }
  return null;
}
