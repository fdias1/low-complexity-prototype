export const DECISION_MARKER = "<!-- low-complexity-prototype -->";

export function formatDecision(result, context = {}) {
  if (result.approve) {
    const services = result.services.length > 0 ? result.services.join(", ") : "(none)";
    const lines = [
      DECISION_MARKER,
      "Low-complexity check passed. This pull request is approved.",
      "",
      `Files: ${result.files} (maximum ${result.limits.maxFiles}).`,
      `Lines: ${result.lines} (maximum ${result.limits.maxLines}).`,
      `Services: ${services} (maximum ${result.limits.maxServices}).`,
      `Rule: ${result.rule}`,
    ];
    if (context.headSha) lines.push(`Head: ${context.headSha}`);
    return lines.join("\n");
  }

  return [
    DECISION_MARKER,
    "Low-complexity check did not approve this pull request.",
    "",
    `Reason: ${result.reason}`,
  ].join("\n");
}
