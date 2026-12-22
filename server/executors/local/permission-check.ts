// Claude ACP currently writes these SDK notifications to stderr, sometimes in chunks.
export function permissionCheckReader(report: (toolCallId: string, status: 'checking' | 'done') => void) {
  let tail = ''
  return (chunk: string, sessionId: string) => {
    const lines = (tail + chunk).split('\n')
    tail = lines.pop() ?? ''
    if (tail.length > 8192) tail = ''
    for (const line of lines) {
      if (!sessionId || !line.includes('permission_check_status')) continue
      let event
      try { event = JSON.parse(line.replace(/^Unexpected case:\s*/, '')) }
      catch { continue }
      if (event?.type === 'system' && event.subtype === 'permission_check_status' && event.session_id === sessionId
        && typeof event.tool_use_id === 'string' && event.tool_use_id && ['checking', 'done'].includes(event.status)) {
        report(event.tool_use_id, event.status)
      }
    }
  }
}
