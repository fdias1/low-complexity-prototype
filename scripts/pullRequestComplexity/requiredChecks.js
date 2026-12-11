// Drop the current job so this workflow does not wait on its own in-progress check.
export function selectChecksToWaitFor(policyChecks, protectionChecks, currentJob) {
  const names = [];
  for (const name of [...policyChecks, ...protectionChecks]) {
    if (typeof name !== "string" || name.length === 0 || name === currentJob) continue;
    if (!names.includes(name)) names.push(name);
  }
  return names;
}
