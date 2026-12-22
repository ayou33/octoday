/** Keep Claude's reason in the timeline and its full guidance in the tool log. */
export function claudeDenialReason(output: unknown) {
  const prefix = 'Permission for this action was denied by the Claude Code auto mode classifier.'
  if (typeof output !== 'string' || !output.startsWith(prefix)) return
  const reason = output.slice(prefix.length).trim().replace(/^Reason:\s*/, '')
  return reason.split(" If you have other tasks that don't depend on this action,")[0] || output
}
